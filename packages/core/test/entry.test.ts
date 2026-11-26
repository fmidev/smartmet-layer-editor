import * as fs from "node:fs";
import { builtinModules } from "node:module";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import * as main from "../src/index.js";
import * as node from "../src/node.js";

const SRC = path.join(import.meta.dirname, "../src");
const pkg = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "../package.json"), "utf8"));

/** Every module reachable from `entry` through relative imports, and the bare specifiers they import. */
function importGraph(entry: string): { files: string[]; bare: string[] } {
  const files = new Set<string>();
  const bare = new Set<string>();
  const visit = (file: string) => {
    if (files.has(file)) return;
    files.add(file);
    const text = fs.readFileSync(file, "utf8");
    for (const m of text.matchAll(/(?:^|\n)\s*(?:import|export)\b[^;]*?\bfrom\s+"([^"]+)"|\bimport\s*\(\s*"([^"]+)"\s*\)|(?:^|\n)\s*import\s+"([^"]+)"/g)) {
      const spec = m[1] ?? m[2] ?? m[3];
      if (spec.startsWith(".")) visit(path.resolve(path.dirname(file), spec.replace(/\.js$/, ".ts")));
      else bare.add(spec);
    }
  };
  visit(entry);
  return { files: [...files].map((f) => path.relative(SRC, f)).sort(), bare: [...bare].sort() };
}

describe("package entries", () => {
  it("package.json exports the browser-safe main entry and the ./node entry", () => {
    expect(pkg.exports).toEqual({
      ".": { source: "./src/index.ts", default: "./dist/index.js" },
      "./node": { source: "./src/node.ts", default: "./dist/node.js" },
    });
  });

  it("nothing reachable from the main entry imports a Node.js module", () => {
    const { files, bare } = importGraph(path.join(SRC, "index.ts"));
    expect(files).not.toContain("node.ts");
    expect(files.length).toBeGreaterThan(15);
    const builtins = new Set(builtinModules);
    expect(bare.filter((s) => s.startsWith("node:") || builtins.has(s.split("/")[0]))).toEqual([]);
    // Runtime dependencies only (postcss maps its fs/path/url imports to false for browsers).
    const pkgName = (s: string) => s.split("/").slice(0, s.startsWith("@") ? 2 : 1).join("/");
    expect([...new Set(bare.map(pkgName))]).toEqual(Object.keys(pkg.dependencies).sort());
  });

  it("the main entry exports exactly the public API", () => {
    expect(Object.keys(main).sort()).toEqual(
      [
        "addLayer",
        "addQid",
        "blockingRefs",
        "deleteLayer",
        "duplicateLayer",
        "idReferences",
        "layerDependents",
        "mapPath",
        "moveLayer",
        "productDependents",
        "suggestQid",
        "applyPalette",
        "copyPalette",
        "detectPattern",
        "formatAuto",
        "insertBand",
        "mergeBands",
        "regenerateNames",
        "ScaleOpError",
        "setBandColour",
        "setBandStrokeWidth",
        "setGenerator",
        "setVariantValue",
        "variantOverrideKey",
        "variantTable",
        "styleModel",
        "shiftLimits",
        "splitBand",
        "applyCssEdits",
        "applyJsonEdits",
        "diffJson",
        "editsFromCompact",
        "analyseDuplication",
        "buildCheckoutIndex",
        "compactLineCounts",
        "findDuplicateFiles",
        "findRepeatedBlocks",
        "findVariantGroups",
        "rankSavings",
        "readIncludeFiles",
        "readProducts",
        "suggestionsFor",
        "affectedProducts",
        "overlayFs",
        "planConsolidate",
        "planExtractInclude",
        "planFiles",
        "planMergeIntoVariants",
        "planUseInclude",
        "probeIndex",
        "symlinksUnder",
        "probingFs",
        "productRefOf",
        "chooseVariantKey",
        "proveEquivalent",
        "buildUsageIndex",
        "checkLayerSettings",
        "checkProductSettings",
        "checkScale",
        "commonSettings",
        "layerSchema",
        "layerSettings",
        "layerTypes",
        "settingDoc",
        "adviseGriddedParameter",
        "checkGriddedLayer",
        "checkGriddingDefinition",
        "GRIDDED_NAME",
        "GRIDDING_DIR",
        "listGriddedProducers",
        "readGriddedProducer",
        "allowedValues",
        "checkSmoothing",
        "readSmoothing",
        "smoothingEdits",
        "smoothingTarget",
        "SMOOTHING_LAYER_TYPES",
        "SMOOTHING_PRESETS",
        "SMOOTHING_SETTINGS",
        "structAt",
        "structNames",
        "structSchema",
        "typeForms",
        "expandWmsLayers",
        "formatColour",
        "formatCompact",
        "formatCompactMapped",
        "formatResolved",
        "decodeUtf8",
        "interpolatePalette",
        "layersDir",
        "listCustomers",
        "listLayerFiles",
        "listProducts",
        "listResourceFiles",
        "isProbeFilename",
        "looksValidFilename",
        "locatePath",
        "memFs",
        "offsetToLine",
        "openCheckout",
        "parseColour",
        "parseCssDoc",
        "parseJsonDoc",
        "productOutline",
        "readScale",
        "readTextFile",
        "resolveFilePath",
        "resolveJsonInclude",
        "resolveProduct",
        "resolveSvgPath",
        "rootDir",
        "toJson",
        "validateProduct",
        "wmsLayerName",
        "findNode",
        "pressTree",
        "walkPress",
        "groupEdits",
        "moveEdits",
        "moveKind",
        "ungroupEdits",
        "XY_LAYERS",
        "formatTransform",
        "isPureTranslate",
        "parseTranslate",
        "withTranslate",
        "stationOf",
        "resizeEdits",
        "RESIZABLE",
        "shapeOf",
        "shapeEdits",
        "docAt",
        "exposeEdits",
        "isExposed",
        "templateFields",
        "templateInfo",
        "findLocations",
        "groupLocations",
        "locationEdits",
        "spreadNames",
        "swapSetEdits",
        "symbolRefs",
        "symbolSet",
        "enumValues",
        "fieldKind",
        "panelSettings",
        "structSettings",
        "addLayerEdits",
        "duplicateEdits",
        "BLOCK_LAYERS",
        "makeShapeEdits",
        "addBlockEdits",
        "insertLayerEdits",
        "MAP_BLOCK_SIZE",
                "newSuperblock",
        "newMap",
        "MAP_BLOCK_TYPE",
        "conditionOf",
        "intersectOf",
        "itemsOfShow",
        "parameterProblem",
        "parseParameter",
        "superblockProblems",
        "MAP_SHOW",
        "MAP_TOWNS",
        "fromTemplateEdits",
        "NEW_LAYER_KINDS",
        "NEW_LAYER_LABELS",
        "newLayer",
        "newPressProduct",
        "newPressProductText",
        "PAGE_SIZES",
        "pageProblem",
        "productNameProblem",
        "unusedQid",
        "CHART_AGGREGATES",
        "CHART_PERIODS",
        "CHART_SERIES_PRESETS",
        "CHART_SERIES_TYPES",
        "chartPeriodId",
        "chartProblems",
        "isObservationProducer",
        "monthlyAggregate",
        "OBSERVATION_PRODUCERS",
        "parseDash",
        "seriesColour",
        "seriesStyle",
        "unusedClass",
        "classConventions",
        "gridCellOf",
        "KNOWN_GRID_CELLS_M",
        "metresPerPixel",
        "parameterClass",
        "printedStylePresets",
        "pseudoGaussianVariance",
        "rule98",
        "ruleSuggestions",
        "SUGGESTION_THRESHOLDS",
        "ciede2000",
        "labOf",
        "scaleReadability",
        "simulateDeficiency",
        "jaggedness",
        "LAYOUT_THRESHOLDS",
        "pathRings",
        "ringArea",
        "speckles",
        "FONT_KEYS",
        "fontSizeText",
        "hoursFor",
        "intListText",
        "isBold",
        "newCell",
        "parseFontSize",
        "parseIntList",
        "symbolsOfMapping",
        "TABLE_CELL_TYPES",
      ].sort(),
    );
  });

  it("the ./node entry exports nodeFs", () => {
    expect(Object.keys(node)).toEqual(["nodeFs"]);
  });
});
