// @smartmet-layer-editor/core: the public API. Browser-safe: nothing reachable from this file imports a
// Node.js module (checked by test/entry.test.ts); the node:fs Fs is in the "./node" entry
// (src/node.ts). Helpers not listed here are internal and imported by module path in tests.
// Consumed as TypeScript source for now; a build step (JS + .d.ts) is a phase-2 concern.

// Shared types
export type { Issue, IssueCode, JsonPath, JsonValue, Origin, Severity } from "./types.js";

// File access
export { decodeUtf8, memFs, readTextFile, type Fs } from "./fs.js";

// Checkout layout (spec §3.2 tree)
export {
  layersDir,
  listCustomers,
  listLayerFiles,
  listProducts,
  listResourceFiles,
  isProbeFilename,
  looksValidFilename,
  openCheckout,
  rootDir,
  symlinksUnder,
  wmsLayerName,
  type Checkout,
  type ProductRef,
  type RootKind,
} from "./tree/tree.js";

// Lossless documents and edits (jsondoc, cssdoc)
export { locatePath, offsetToLine, parseJsonDoc, type JsonDoc } from "./jsondoc/parse.js";
export { applyJsonEdits, type EditResult, type JsonEdit } from "./jsondoc/edit.js";
export { diffJson, editsFromCompact } from "./jsondoc/diff.js";
export { addLayer, addQid, deleteLayer, duplicateLayer, moveLayer, suggestQid, type OpFailCode, type OpResult } from "./edit/layers.js";
export {
  blockingRefs, idReferences, layerDependents, mapPath, productDependents,
  type Dependents, type DependentsInput, type IdUser, type LayerOp, type QidUser, type RefDependent,
} from "./edit/dependents.js";
export { setVariantValue, variantOverrideKey, variantTable, type VariantTable } from "./edit/variants-edit.js";
export { styleModel, type StyleInfo, type StyleOverride } from "./edit/styles-model.js";
export { applyCssEdits, parseCssDoc, type CssDoc, type CssEdit, type CssRuleInfo } from "./cssdoc/cssdoc.js";

// Display
export { compactLineCounts, formatCompact, formatCompactMapped, type CompactOptions } from "./format/compact.js";
export { formatResolved, type ResolvedSpan } from "./format/resolved.js";
export { formatColour, interpolatePalette, parseColour, type Colour } from "./colour/colour.js";

// Resolution as the server does it (spec §3.3)
export { toJson, type RNode, type RObject } from "./resolve/rnode.js";
export { resolveFilePath, resolveJsonInclude, resolveSvgPath } from "./resolve/lookup.js";
export { resolveProduct, type ResolutionStage, type ResolvedProduct } from "./resolve/product.js";
export type { Substitutions } from "./resolve/substitute.js";
export { expandWmsLayers, type VariantResult, type WmsLayers } from "./variants/variants.js";

// Colour scales, validation, usage index
export { checkScale, formatAuto, readScale, type Band, type BandColours, type ColourSource, type Scale } from "./scale/scale.js";
export {
  applyPalette,
  copyPalette,
  detectPattern,
  insertBand,
  mergeBands,
  regenerateNames,
  ScaleOpError,
  setBandColour,
  setBandStrokeWidth,
  setGenerator,
  shiftLimits,
  splitBand,
  type FileEdits,
} from "./edit/scale-ops.js";
export { validateProduct } from "./validate/validate.js";
export { buildUsageIndex, type UsageIndex } from "./usage/usage.js";

// Checkout index: usage, search, problem counts
export { buildCheckoutIndex, type CheckoutIndex, type ProductProblems, type SearchField, type SearchHit } from "./index/checkout-index.js";

// Duplication analysis and suggestions (spec §8.1–8.2)
export {
  analyseDuplication,
  findDuplicateFiles,
  findRepeatedBlocks,
  findVariantGroups,
  rankSavings,
  readIncludeFiles,
  readProducts,
  suggestionsFor,
  type BlockOccurrence,
  type DuplicateFileGroup,
  type DuplicationReport,
  type IncludeMatch,
  type IncludeSource,
  type ProductSource,
  type RankedSaving,
  type RepeatedBlock,
  type Suggestion,
  type VariantGroup,
} from "./refactor/duplicates.js";

// Refactoring planners and the equivalence proof (spec §8.3–8.4)
export { chooseVariantKey, type KeyChoice, type KeyContext } from "./refactor/variant-keys.js";
export { planConsolidate, planExtractInclude, planMergeIntoVariants, planUseInclude, type PlanResult } from "./refactor/actions.js";
export {
  affectedProducts,
  overlayFs,
  planFiles,
  probeIndex,
  probingFs,
  productRefOf,
  proveEquivalent,
  type ProbeIndex,
  type ProofDifference,
  type ProofResult,
  type RefactorKind,
  type RefactorPlan,
} from "./refactor/proof.js";

// Product outline (views and layers of a resolved product)
export { productOutline, type OutlineNode } from "./outline/outline.js";

// Layer schema from the plugin reference
export {
  adviseGriddedParameter,
  checkGriddedLayer,
  checkGriddingDefinition,
  GRIDDED_NAME,
  GRIDDING_DIR,
  listGriddedProducers,
  readGriddedProducer,
  type GriddedParameter,
  type GriddingAdvice,
  type GriddedProducer,
} from "./gridding/gridding.js";
export {
  checkSmoothing,
  readSmoothing,
  smoothingEdits,
  smoothingTarget,
  SMOOTHING_LAYER_TYPES,
  SMOOTHING_PRESETS,
  SMOOTHING_SETTINGS,
  type Smoothing,
  type SmoothingContext,
  type SmoothingPreset,
  type SmoothingSetting,
  type SmoothingTarget,
  type SmoothingValue,
} from "./smoothing/smoothing.js";
export { allowedValues, checkLayerSettings, checkProductSettings, commonSettings, layerSchema, layerSettings, layerTypes, settingDoc, structAt, structNames, structSchema, typeForms, type LayerSchema, type SettingDoc, type StructSchema } from "./schema/schema.js";
export { findNode, pressTree, walk as walkPress, type PressNode } from "./press/model.js";
export { BLOCK_LAYERS, groupEdits, repeatEdits, makeShapeEdits, moveEdits, moveKind, resizeEdits, RESIZABLE, shapeEdits, shapeOf, stationOf, ungroupEdits, XY_LAYERS, type PressEditResult } from "./press/edits.js";
export { convertEntry, countFromTimesEdits, entryForm, firstInnerTime, formatRepeatTime, MAX_REPEAT_COPIES, repeatCopies, repeatCount, repeatProblems, repeatQidClashes, repeatSetPaths, repeatSetStart, repeatSetValue, repeatTimeKeys, repeatTimes, repeatZone, timesFromCountEdits, zoneEdits, type RepeatCopy, type RepeatEntryForm, type RepeatTime } from "./press/repeat.js";
export { alignDeltas, snapDelta, type AlignBox, type AlignHow } from "./press/align.js";
export { renameEdits } from "./press/rename.js";
export { stackEdits, type StackHow } from "./press/stack.js";
export { variableUses, type VariableUse } from "./press/variables.js";
export { pasteLayers } from "./press/paste.js";
export { producerUses, type ProducerUse } from "./press/producers.js";
export { extentArea, fitArea, moveArea, regionWhere, sideBySideTimes, timesToRepeatEdits, type FitTown, type FittedArea } from "./press/regions.js";
export { formatTransform, isPureTranslate, parseTranslate, withTranslate } from "./press/transform.js";
export { enumValues, fieldKind, panelSettings, structSettings, type FieldKind } from "./press/fields.js";
export { docAt, exposeEdits, isExposed, linkedEdits, templateFields, templateInfo, type TemplateField } from "./press/template.js";
export { findLocations, groupLocations, locationEdits, spreadNames, type FoundLocation, type LocationGroup, type LocationUse } from "./press/locations.js";
export { swapSetEdits, symbolRefs, symbolSet } from "./press/symbols.js";
export { addBlockEdits, addLayerEdits, demoCopyEdits, duplicateEdits, fromTemplateEdits, insertLayerEdits, NEW_LAYER_KINDS, NEW_LAYER_LABELS, newLayer, newPressProduct, newPressProductText, PAGE_SIZES, pageProblem, productNameProblem, unusedQid, type AddWhere, type NewBlockKind, type NewLayerKind, type NewPressProductOptions } from "./press/create.js";
export { CATALOG_GROUPS, catalogue, DOMESTIC_TOWNS, EUROPEAN_CITIES, FINLAND_BOUNDS, FINNISH_TOWNS, HOLIDAY_DESTINATIONS, townsIn, type CatalogContext, type CatalogGroup, type CatalogItem } from "./press/catalog.js";
export { conditionOf, intersectOf, itemsOfShow, MAP_BLOCK_SIZE, MAP_BLOCK_TYPE, MAP_SHOW, MAP_TOWNS, newMap, newSuperblock, parameterProblem, parseParameter, superblockProblems, type MapContour, type MapOptions, type MaskCondition, type SuperblockParameter } from "./press/blocks.js";
export { CHART_AGGREGATES, CHART_PERIODS, CHART_SERIES_PRESETS, CHART_SERIES_TYPES, chartPeriodId, chartProblems, isObservationProducer, monthlyAggregate, OBSERVATION_PRODUCERS, parseDash, seriesColour, seriesStyle, unusedClass } from "./press/chart.js";
export { FONT_KEYS, fontSizeText, hoursFor, intListText, isBold, newCell, parseFontSize, parseIntList, symbolsOfMapping, TABLE_CELL_TYPES, type SymbolMapping, type TableCellType } from "./press/table.js";
export { classConventions, gridCellOf, KNOWN_GRID_CELLS_M, metresPerPixel, parameterClass, printedStylePresets, pseudoGaussianVariance, rule98, ruleSuggestions, SUGGESTION_THRESHOLDS, type EditorSuggestion, type ParameterClass, type PrintedStylePreset, type RuleContext, type SuggestionBasis } from "./suggest/rules.js";
export { ciede2000, labOf, scaleReadability, simulateDeficiency, type Deficiency, type Lab, type ReadabilityFinding } from "./colour/readability.js";
export { jaggedness, LAYOUT_THRESHOLDS, pathRings, ringArea, speckles, type Jaggedness, type Ring } from "./suggest/geometry.js";
export { wmsForm, type FormGroup } from "./wms/form.js";
export { capabilitiesChecks, productMeta, type CapsCheck, type CapsDimension, type CapsLayerInfo, type CapsStyle } from "./wms/capabilities.js";
export { resolutionOf, toggleZoomLimits, visibleAt, zoomLayers, zoomLimitEdits, zoomStrip, type ZoomBox, type ZoomLayer, type ZoomLevel, type ZoomLimits, type ZoomToggle } from "./wms/zoom.js";
export { defIds, EFFECT_CATALOGUE, effectDoc, filterParams, filterUrl, parseFilterUrl, type CatalogueEffect, type FilterParam } from "./svg/effects.js";
export { currentLineStyle, LINE_STYLES, lineStyleEdits, type LineStyle } from "./svg/lines.js";
