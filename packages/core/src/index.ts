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
  LazyAssetRef,
  EmbeddedPreviewOptions,
  EmbeddedPreviewHandle,
  EmbeddedPreviewService
} from "./plugin";

// 输入与容器
export { readSource, openSource, extFromName, DEFAULT_RANGE_THRESHOLD_BYTES } from "./io/source";
export type {
  DocumentSource,
  ReadSourceOptions,
  ReadSourceResult,
  OpenSourceOptions,
  OpenedInput
} from "./io/source";
export {
  UrlRangeSource,
  BlobRangeSource,
  probeUrlRange,
  parseContentRange,
  RangeUnsupportedError,
  RANGE_PROBE_HEAD_BYTES
} from "./io/range";
export type { RandomAccessSource, UrlRangeSourceInit, UrlRangeProbeResult } from "./io/range";
export { ZipArchive, isZipMagic, locateZipDirectory, parseZipCentralDirectory } from "./io/zip";
export type { ZipEntryInfo, ZipSparseData, ZipDirectoryLocation } from "./io/zip";
export {
  readSparseIndex,
  prepareSparseZip,
  createSparseAssetLoader,
  readZipEntryFromSource,
  sniffZipEntryMimeFromSource,
  shouldDeferZipEntry,
  readAllFromRange
} from "./io/sparse";
export type {
  SparseIndex,
  SparseZipIndex,
  SerializedSparseContainer,
  SparseEntryMode,
  PrepareSparseOptions
} from "./io/sparse";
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

// 文本预览
export { textPlugin, TEXT_PLUGIN_FORMATS } from "./text/index";
export { detectTextEncoding, isProbablyText, decodeTextBytes } from "./text/detect";
export type { TextEncoding, TextDetection } from "./text/detect";
export { detectTextLanguage, EXT_LANGUAGE_MAP, TEXT_EXTENSIONS, TEXT_LANGUAGE_LABELS } from "./text/language";
export type { TextLanguage } from "./text/language";
export {
  LOG_LEVEL_NONE,
  LOG_LEVEL_TRACE,
  LOG_LEVEL_DEBUG,
  LOG_LEVEL_INFO,
  LOG_LEVEL_WARN,
  LOG_LEVEL_ERROR,
  logLevelFromWord,
  detectLogHeader,
  looksLikeLogHeader
} from "./text/log";
export type { LogLevel, LogHeaderMatch } from "./text/log";
export { parseText, getTextLine, buildLineStarts, TEXT_JSON_PRETTY_MAX_CHARS } from "./text/parse";
export type { TextDoc } from "./text/parse";
export {
  createTextRenderer,
  TEXT_LINE_HEIGHT,
  TEXT_OVERSCAN,
  TEXT_VIRTUAL_LINE_THRESHOLD,
  TEXT_VIRTUAL_CHAR_THRESHOLD,
  TEXT_MAX_LINE_RENDER_CHARS
} from "./text/render";
export { renderMarkdownToElement, MARKDOWN_RENDER_MAX_CHARS } from "./text/markdown";
export type { MarkdownRenderResult } from "./text/markdown";
export {
  tokenizeTextLine,
  advanceVueBlock,
  createVueBlockState,
  vueBlockLanguage,
  vueBlockMode,
  createJsxScanState,
  encodeJsxState,
  decodeJsxState
} from "./text/syntax";
export type { TextToken, TokenType, VueBlockLanguage, VueBlockState, JsxScanState } from "./text/syntax";

// 渲染原语
export { createAssetStore, sniffImageMime, guessImageMimeByName, guessMediaMimeByName } from "./render/assets";
export type { AssetStoreOptions } from "./render/assets";
export { el, div, span, setStyles, clearElement } from "./render/dom";
export type { ElementStyleMap } from "./render/dom";
export { createScaledCanvas } from "./render/canvas";
export type { ScaledCanvas, ScaledCanvasOptions } from "./render/canvas";
export { openImageLightbox, pointInQuad } from "./render/imagePreview";
export { safeExternalUrl, isSafeExternalUrl, openExternalLinkConfirm } from "./render/linkConfirm";
export type { ExternalLinkConfirmOptions, ExternalLinkConfirmHandle } from "./render/linkConfirm";
export { ensureLoadingStyle, createLoadingIndicator } from "./render/loading";
export type { LoadingVariant, LoadingIndicatorOptions, LoadingIndicator } from "./render/loading";
export { isMobileViewport, shouldDefaultFit, getScrollContentSize } from "./render/viewport";
export type { Size2D } from "./render/viewport";
export { createPagePrewarm } from "./render/pagePrewarm";
export type { PagePrewarm, PagePrewarmOptions } from "./render/pagePrewarm";
export { attachPinchZoom, zoomAroundContent, syncZoomSelect } from "./render/pinchZoom";
export type { PinchZoomInfo, PinchZoomOptions } from "./render/pinchZoom";
export { attachCtrlWheelZoom, stepWheelZoom, WHEEL_ZOOM_STEP } from "./render/wheelZoom";
export type { CtrlWheelZoomInfo, CtrlWheelZoomOptions } from "./render/wheelZoom";
export {
  MOBILE_TOOLBAR_ATTR,
  ensureMobileChromeStyle,
  setMobileToolbarMode,
  createPageBadge
} from "./render/mobileChrome";
export type { PageBadgeHandle } from "./render/mobileChrome";
export type {
  ImageLightboxBytes,
  ImageLightboxSource,
  ImageLightboxOptions,
  ImageLightboxHandle,
  ImageQuad
} from "./render/imagePreview";

// 图表引擎（DrawingML ChartSpace 解析 + Canvas/SVG 绘制）
export { parseChartSpace, clearChartIssue, DEFAULT_THEME_COLORS } from "./chart/parse";
export type {
  ChartKind,
  ChartIssue,
  ChartSeriesRef,
  ChartSeries,
  ChartDataLabel,
  ChartLabelStyle,
  ChartLabelOptions,
  ChartAxisSpec,
  ChartLegendSpec,
  ChartSpec,
  ChartParseOptions
} from "./chart/parse";
export { paintChart, formatChartNumber, DEFAULT_CHART_PALETTE } from "./chart/paint";
export { paintChartSvg } from "./chart/svg";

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
