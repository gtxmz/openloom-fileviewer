// 主库对外入口

export { OpenLoomFileViewer } from "./viewer";
export type { OpenLoomFileViewerOptions, OpenOptions, OpenResult, Timings, ProgressEvent, ViewerEvents } from "./viewer";

export { OpenLoomFileViewerError, isOpenLoomFileViewerError, toOpenLoomFileViewerError, normalizeErrorCode } from "./errors";
export type { OpenLoomFileViewerErrorCode } from "./errors";

export { DEFAULT_LIMITS, resolveLimits } from "./options";
export type { Limits } from "./options";
export { createAbortController } from "./util/abort";

export { PluginRegistry } from "./registry";
export type {
  OpenLoomFileViewerPlugin,
  PluginResolver,
  DetectHint,
  ParseContext,
  RenderHost,
  Renderer,
  Warning,
  AssetStore,
  EmbeddedPreviewOptions,
  EmbeddedPreviewHandle,
  EmbeddedPreviewService
} from "./plugin";

// 输入与容器
export { readSource, extFromName } from "./io/source";
export type { DocumentSource, ReadSourceOptions, ReadSourceResult } from "./io/source";
export { ZipArchive, isZipMagic } from "./io/zip";
export type { ZipEntryInfo } from "./io/zip";
export { CfbReader, isCfb } from "./io/cfb";
export type { CfbEntry } from "./io/cfb";
export { parseXml, decodeText, decodeXmlEntities } from "./io/xml";
export type { XmlElement, XmlParseOptions } from "./io/xml";
export { sniffContainer } from "./sniff";
export type { SniffResult, ContainerKind } from "./sniff";

// 排版原语
export {
  EMU_PER_INCH,
  EMU_PER_PX,
  TWIPS_PER_INCH,
  TWIPS_PER_PX,
  PT_PER_INCH,
  ptToPx,
  pxToPt,
  emuToPx,
  twipToPx,
  halfPtToPx,
  eighthPtToPx,
  inchToPx,
  cmToPx,
  mmToPx,
  round2,
  parseNum
} from "./layout/units";
export {
  clamp255,
  hexToRgb,
  rgbToHex,
  rgbToCss,
  applyTintShade,
  hexPercent,
  rgbToHsl,
  hslToRgb,
  applyDrawingTransforms
} from "./layout/color";
export type { Rgb, DrawingTransforms } from "./layout/color";
export { cssFontFamily, cssFont } from "./layout/font";
export type { FontFaceSpec } from "./layout/font";
export { measureText, wrapText, resetMeasureCache } from "./layout/text";
export type { TextMetricsStyle, WrappedLine } from "./layout/text";

// DrawingML 几何引擎
export {
  evalGuideFormula,
  resolveGuideFormulas,
  shapeBaseEnv,
  tokenizeGuideFormula,
  guideSin,
  guideCos,
  guideTan,
  isGuideAtomToken
} from "./geometry/guide";
export type { GuideEnv, GuideFormula } from "./geometry/guide";
export {
  identityMatrix,
  multiplyMatrix,
  translateMatrix,
  scaleMatrix,
  rotateMatrix,
  flipMatrix,
  rotateAboutMatrix,
  transformPoint,
  transformPath,
  arcToBeziers,
  ellipseCmds,
  pathBounds,
  paintPath,
  pathToSvg,
  rectCmds,
  polygonCmds
} from "./geometry/path";
export type { PathCmd, Matrix, Bounds, ArcResult } from "./geometry/path";
export {
  presetShapeDefinitions,
  presetShapeNameList,
  hasPresetShape,
  getPresetShapeDef,
  resolvePresetCommands,
  resolvePresetGeometry,
  resolveCustomGeometry
} from "./geometry/presets";
export type {
  PresetCoord,
  PresetPathCommand,
  PresetPathDef,
  PresetShapeDef,
  ResolvedPresetPath,
  ResolvedPresetGeometry,
  CustomPathInput
} from "./geometry/presets";

// 渲染原语
export { createAssetStore, sniffImageMime } from "./render/assets";
export { el, div, span, setStyles, clearElement } from "./render/dom";
export type { ElementStyleMap } from "./render/dom";
export { createScaledCanvas } from "./render/canvas";
export type { ScaledCanvas, ScaledCanvasOptions } from "./render/canvas";
export { openImageLightbox, pointInQuad } from "./render/imagePreview";
export type {
  ImageLightboxBytes,
  ImageLightboxSource,
  ImageLightboxOptions,
  ImageLightboxHandle,
  ImageQuad
} from "./render/imagePreview";

// 图表引擎（DrawingML ChartSpace 解析 + Canvas 绘制）
export { parseChartSpace, clearChartIssue, DEFAULT_THEME_COLORS } from "./chart/parse";
export type {
  ChartKind,
  ChartIssue,
  ChartSeriesRef,
  ChartSeries,
  ChartAxisSpec,
  ChartLegendSpec,
  ChartSpec,
  ChartParseOptions
} from "./chart/parse";
export { paintChart, formatChartNumber, DEFAULT_CHART_PALETTE } from "./chart/paint";

// Worker 协议与运行时
export { serveWorker } from "./worker/runtime";
export type { WorkerHandler } from "./worker/runtime";
export { runParse } from "./worker/host";
export type { RunParseOptions } from "./worker/host";
export type { HostToWorkerMessage, WorkerToHostMessage } from "./worker/protocol";

// 公式引擎（阶段 E）
export { FormulaEngine, FormulaSyntaxError, formulaError, isFormulaError, isFormulaMatrix, parseFormula, shiftFormulaAst } from "./formula";
export type {
  FormulaErrorCode,
  FormulaError,
  FormulaScalar,
  CellRangeRef,
  FormulaMatrix,
  FormulaValue,
  FormulaNode,
  FormulaHost,
  EvalPosition,
  FormulaEngineOptions
} from "./formula";

// 图元文件与位图（阶段 F）
export { isEmf, isWmf, parseMetafile, paintMetafile, renderMetafileToCanvas } from "./metafile";
export type {
  MetafileKind,
  MetafileInfo,
  MetafileCommand,
  RenderMetafileOptions,
  MetafilePoint,
  MetafileRect,
  MetafileTransform,
  MetafileStateCommand,
  MetafileObjectCommand,
  MetafileShapeCommand,
  MetafileTextCommand,
  MetafileBitmapCommand,
  MetafilePathCommand,
  MetafileRegionCommand,
  MetafileGradientVertex,
  MetafileGradientRect,
  MetafileGradientTriangle,
  MetafileGradientCommand
} from "./metafile";
export { isPict, parsePict, renderPictToCanvas } from "./metafile";
export type { PictInfo, PictCommand, PictVerb, PictBitmapCommand } from "./metafile";
export { decodeBmp, rasterToCanvas } from "./render/bitmap";
export type { DecodedRaster } from "./render/bitmap";
export { decodeTiff } from "./render/tiff";
