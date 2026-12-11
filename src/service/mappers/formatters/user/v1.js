import { FileUploadField } from '@defra/forms-engine-plugin/engine/components/FileUploadField.js'
import { FormComponent } from '@defra/forms-engine-plugin/engine/components/FormComponent.js'
import { ListFormComponent } from '@defra/forms-engine-plugin/engine/components/ListFormComponent.js'
import * as Components from '@defra/forms-engine-plugin/engine/components/index.js'
import { FormModel } from '@defra/forms-engine-plugin/engine/models/FormModel.js'
import { Engine, hasComponents, hasRepeater } from '@defra/forms-model'

import { escapeContent, escapeFileLabel } from '~/src/lib/notify.js'
import { getRelevantPagesForLegacy } from '~/src/service/mappers/formatters/human/v1.js'
import {
  findRepeaterPageByKey,
  formatGeospatialField,
  formatLocationField,
  formatMultilineTextField,
  formatUkAddressField,
  repeaterAnswersKey
} from '~/src/service/mappers/formatters/shared.js'

/**
 * Check if an optional field should be skipped (no value provided)
 * @param {Component} field
 * @param {RichFormValue | null} richFormValue
 * @returns {boolean}
 */
function shouldSkipOptionalField(field, richFormValue) {
  const isRequired = field.options?.required ?? true

  if (isRequired) {
    return false // Never skip a required field
  }

  const hasNoValue = richFormValue === null || richFormValue === undefined

  // For file uploads, check if array is empty
  const isEmptyFileUpload =
    field instanceof FileUploadField &&
    Array.isArray(richFormValue) &&
    richFormValue.length === 0

  return hasNoValue || isEmptyFileUpload
}

/**
 * Build the question lines for a main form entry (non-repeater field)
 * @param {Component | undefined} field
 * @param {unknown} richFormValue
 * @param {Translator} translator
 * @returns {string[] | undefined} the question lines, or undefined when the entry is skipped
 */
function buildMainQuestionLines(field, richFormValue, translator) {
  if (!(field instanceof FormComponent)) {
    return undefined
  }

  if (
    shouldSkipOptionalField(
      field,
      /** @type {RichFormValue | null} */ (richFormValue)
    )
  ) {
    return undefined
  }

  const answer = field.getDisplayStringFromFormValue(
    /** @type {any} */ (richFormValue),
    translator
  )

  // Also skip if optional and the display string is empty
  if (!field.options.required && answer === '') {
    return undefined
  }

  const label = escapeContent(
    translator.tComponent(/** @type {ComponentDef} */ (field), 'title')
  )

  // Questions use heading level 1 (#), with the answer line(s) beneath
  return [
    `# ${label}\n`,
    generateFieldLine(
      answer,
      field,
      /** @type {RichFormValue} */ (richFormValue),
      translator
    )
  ]
}

/**
 * Process main form entries (non-repeater fields)
 * @param {FormAdapterSubmissionMessage} formSubmissionMessage
 * @param {FormModel} formModel
 * @param {Translator} translator
 * @returns {Map<string, string[]>}
 */
function processMainEntries(formSubmissionMessage, formModel, translator) {
  const componentMap = new Map()

  const mainEntries = Object.entries({
    ...formSubmissionMessage.data.main,
    ...formSubmissionMessage.data.files
  })

  for (const [key, richFormValue] of mainEntries) {
    const questionLines = buildMainQuestionLines(
      formModel.componentMap.get(key),
      richFormValue,
      translator
    )

    if (questionLines) {
      componentMap.set(key, questionLines)
    }
  }

  return componentMap
}

/**
 * Build the question and answer lines for one component of a repeater item
 * @param {FormComponent} componentField
 * @param {RichFormValue | null | undefined} componentValue
 * @param {Translator} translator
 * @returns {string[]} the lines, or an empty array when the component is skipped
 */
function buildRepeaterComponentLines(
  componentField,
  componentValue,
  translator
) {
  // Skip if no value
  if (
    componentValue === null ||
    componentValue === undefined ||
    componentValue === ''
  ) {
    return []
  }

  const componentAnswer = componentField.getDisplayStringFromFormValue(
    /** @type {any} */ (componentValue),
    translator
  )

  // Skip if optional and the display string is empty (e.g. an empty checkbox array)
  const isRequired = componentField.options?.required ?? true

  if (!isRequired && componentAnswer === '') {
    return []
  }

  const componentLabel = escapeContent(
    translator.tComponent(/** @type {ComponentDef} */ (componentField), 'title')
  )

  // Question text uses heading level 2 (##), answer beneath with blank line separation
  return [
    `## ${componentLabel}\n`,
    generateFieldLine(
      componentAnswer,
      /** @type {Component} */ (/** @type {unknown} */ (componentField)),
      componentValue,
      translator
    )
  ]
}

/**
 * Process a single repeater item, listing every component answer for that item
 * @param {string} itemLabel
 * @param {FormComponent[]} componentFields
 * @param {Record<string, RichFormValue | null>} itemData
 * @param {Translator} translator
 * @returns {string[]}
 */
function processRepeaterItem(itemLabel, componentFields, itemData, translator) {
  const answerLines = componentFields.flatMap((componentField) =>
    buildRepeaterComponentLines(
      componentField,
      itemData[componentField.name],
      translator
    )
  )

  // Drop the item entirely when none of its components hold a value
  if (!answerLines.length) {
    return []
  }

  // Repeater item label uses heading level 1 (#)
  return [`# ${escapeContent(itemLabel)}\n`, ...answerLines]
}

/**
 * Process repeater sections
 * Each repeater item gets its own section with H1 for the item label
 * and H2 for each question within that item
 * @param {FormAdapterSubmissionMessage} formSubmissionMessage
 * @param {FormDefinition} formDefinition
 * @param {FormModel} formModel
 * @param {Translator} translator
 * @returns {Map<string, string[]>}
 */
function processRepeaterEntries(
  formSubmissionMessage,
  formDefinition,
  formModel,
  translator
) {
  const { tPage } = translator

  const componentMap = new Map()

  const repeaterEntries = Object.entries(formSubmissionMessage.data.repeaters)

  for (const [key, repeaterData] of repeaterEntries) {
    const repeaterPage = findRepeaterPageByKey(key, formDefinition)

    if (!hasRepeater(repeaterPage)) {
      continue
    }

    const repeaterTitle =
      escapeContent(tPage(repeaterPage, 'repeatTitle')) ||
      repeaterPage.repeat.options.title
    const repeaterItems =
      /** @type {Record<string, RichFormValue | null>[]} */ (repeaterData)

    if (!hasComponents(repeaterPage)) {
      continue
    }

    // Filtering out guidance components by checking for 'title' property (isFormComponent property is not available).
    const componentFields = repeaterPage.components
      .filter((cd) => 'title' in cd)
      .flatMap((cd) => {
        const field = formModel.componentMap.get(cd.name)
        return field instanceof FormComponent ? [field] : []
      })

    const questionLines = repeaterItems.flatMap((itemData, index) =>
      processRepeaterItem(
        `${repeaterTitle} ${index + 1}`,
        componentFields,
        itemData,
        translator
      )
    )

    // Store the whole repeater under a single key
    componentMap.set(repeaterAnswersKey(key), questionLines)
  }

  return componentMap
}

/**
 * Assemble output lines in the correct order
 * @param {string[]} order
 * @param {Map<string, string[]>} componentMap
 * @returns {string}
 */
function assembleOutput(order, componentMap) {
  /** @type {string[]} */
  const lines = []

  for (const key of order) {
    const componentLines = componentMap.get(key)

    if (componentLines) {
      lines.push(...componentLines)
    }
  }

  return lines.join('\n').trim()
}

/**
 * User answers formatter for confirmation emails
 * Generates Markdown output of questions with answers for the form submitter
 * @param {FormAdapterSubmissionMessage} formSubmissionMessage
 * @param {FormDefinition} formDefinition
 * @param {Translator} translator
 * @returns {string}
 */
export function formatter(formSubmissionMessage, formDefinition, translator) {
  const formModel = new FormModel(
    formDefinition,
    { basePath: '' },
    /** @type {any} */ ({})
  )
  const order = calculateOrder(formDefinition, formSubmissionMessage)

  // Process main entries and repeater entries
  const mainComponents = processMainEntries(
    formSubmissionMessage,
    formModel,
    translator
  )
  const repeaterComponents = processRepeaterEntries(
    formSubmissionMessage,
    formDefinition,
    formModel,
    translator
  )

  // Merge component maps
  const componentMap = new Map([...mainComponents, ...repeaterComponents])

  return assembleOutput(order, componentMap)
}

/**
 * Format file upload field - shows only file names (no links for user emails)
 * @param {string} answer
 * @param {Component} _field
 * @param {RichFormValue} richFormValue
 * @returns {string}
 */
function formatFileUploadField(answer, _field, richFormValue) {
  const formAdapterFiles = /** @type {FormAdapterFile[]} */ (
    /** @type {unknown} */ (richFormValue)
  )

  // Skip empty files
  if (!formAdapterFiles.length) {
    return `${escapeContent(answer)}\n`
  }

  // Single file: no bullet point
  if (formAdapterFiles.length === 1) {
    return `${escapeFileLabel(formAdapterFiles[0].fileName)}\n`
  }

  // Just list file names with bullet points
  const fileList = formAdapterFiles
    .map((file) => {
      const filename = escapeFileLabel(file.fileName)
      return `* ${filename}\n`
    })
    .join('')

  return fileList
}

/**
 * Format list form component field (radio, checkbox, select)
 * Uses bullet points only for multiple answers, plain text for single answers
 * @param {string} _answer
 * @param {ListFormComponent} field
 * @param {RichFormValue} richFormValue
 * @param {Translator} translator
 * @returns {string}
 */
function formatListFormComponent(_answer, field, richFormValue, translator) {
  const { tListItem } = translator
  const values = new Set(
    [field.getContextValueFromFormValue(richFormValue)].flat()
  )
  const items = field.items.filter((/** @type {{ value: any }} */ { value }) =>
    values.has(value)
  )

  // Skip empty values
  if (!items.length) {
    return ''
  }

  // Single answer: no bullet point
  if (items.length === 1) {
    return `${escapeContent(tListItem(items[0], 'text'))}\n`
  }

  // Multiple answers: use bullet points
  const formattedItems = items
    .map((/** @type {any} */ item) => {
      const label = escapeContent(tListItem(item, 'text'))
      return `* ${label}\n`
    })
    .join('')

  return formattedItems
}

/**
 * Map of component types to their formatting handlers
 * Using Map to preserve class constructor references
 * @type {Map<new (...args: any[]) => Component, (answer: string, field: Component, richFormValue: RichFormValue, formSubmissionMessage: FormAdapterSubmissionMessage, translator: Translator) => string>}
 */
const fieldHandlers = new Map()
fieldHandlers.set(Components.FileUploadField, formatFileUploadField)
fieldHandlers.set(Components.MultilineTextField, formatMultilineTextField)
fieldHandlers.set(Components.UkAddressField, formatUkAddressField)
fieldHandlers.set(Components.EastingNorthingField, formatLocationField)
fieldHandlers.set(Components.LatLongField, formatLocationField)
fieldHandlers.set(Components.GeospatialField, formatGeospatialField)

/**
 * Generate formatted line for a field value
 * @param {string} answer
 * @param {Component} field
 * @param {RichFormValue} richFormValue
 * @param {Translator} translator
 * @returns {string}
 */
function generateFieldLine(answer, field, richFormValue, translator) {
  // Check list component first (special case with multiple inheritance)
  if (field instanceof ListFormComponent && field instanceof FormComponent) {
    return formatListFormComponent(answer, field, richFormValue, translator)
  }

  // Iterate through registered handlers
  for (const [Type, handler] of fieldHandlers) {
    if (field instanceof Type) {
      return handler(
        answer,
        field,
        richFormValue,
        // The handlers for user-v1 don't need the actual message
        /** @type {FormAdapterSubmissionMessage} */ ({}),
        translator
      )
    }
  }

  // Default handler for all other field types
  return `${escapeContent(answer)}\n`
}

/**
 * Calculate the order of components for output
 * For repeaters, returns the single key holding every item's answers
 * @param {FormDefinition} formDefinition
 * @param {FormAdapterSubmissionMessage} formSubmissionMessage
 * @returns {string[]}
 */
function calculateOrder(formDefinition, formSubmissionMessage) {
  if (formDefinition.engine === Engine.V1) {
    return calculateOrderForLegacy(formDefinition, formSubmissionMessage)
  }

  return formDefinition.pages.flatMap((page) => {
    if (hasComponents(page)) {
      if (hasRepeater(page)) {
        // For repeaters, return the single key holding every item's answers
        return [repeaterAnswersKey(page.repeat.options.name)]
      }
      return page.components.map((component) => component.name)
    }
    return []
  })
}

/**
 * Calculate the order of components for legacy V1 forms
 * @param {FormDefinition} formDefinition
 * @param {FormAdapterSubmissionMessage} formSubmissionMessage
 * @returns {string[]}
 */
function calculateOrderForLegacy(formDefinition, formSubmissionMessage) {
  const legacyOrder = getRelevantPagesForLegacy(
    formDefinition,
    formSubmissionMessage
  )

  // Point repeater keys at the map entry holding every item's answers
  return legacyOrder.map((/** @type {string} */ key) => {
    const repeaterPage = findRepeaterPageByKey(key, formDefinition)
    if (hasRepeater(repeaterPage) && hasComponents(repeaterPage)) {
      return repeaterAnswersKey(key)
    }
    return key
  })
}

/**
 * @import { Component } from '@defra/forms-engine-plugin/engine/components/helpers/components.js'
 * @import { FormAdapterSubmissionMessage, FormAdapterFile, RichFormValue } from '@defra/forms-engine-plugin/engine/types.js'
 * @import { Translator } from '@defra/forms-engine-plugin/types'
 * @import { ComponentDef, FormDefinition } from '@defra/forms-model'
 */
