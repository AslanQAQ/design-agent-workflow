import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { readRp } from '../vendor/zee-rp/scripts/rp-read.mjs';
import { setRecordWidgetText } from '../vendor/zee-rp/scripts/set-widget-text.mjs';
import { setWidgetRichText } from '../vendor/zee-rp/scripts/set-widget-richtext.mjs';
import { duplicatePage } from '../vendor/zee-rp/scripts/duplicate-page.mjs';
import { cloneLibraryWidget } from '../vendor/zee-rp/scripts/clone-library-widget.mjs';
import { checkCompatibility, pngInfo } from './compatibility.mjs';
import { loadCatalog, makePages, appendComponents, applyNavigation, reparentClonedWidget } from './composer.mjs';
import { startNativeValidation, getNativeValidation, getNativeEnvironment,finishNativeValidation } from './native-bridge.mjs';
import {NATIVE_LIMITS} from './native/limits.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const fold = value => process.platform === 'win32' ? value.toLowerCase() : value;
const within = (base, target) => {
  const relative = path.relative(fold(base), fold(target));
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`);
};

export function outputName(value) {
  if (typeof value !== 'string' || value.length > 120 || !value.toLowerCase().endsWith('.rp')
    || value !== path.basename(value) || /[<>:"/\\|?*\x00-\x1f]/.test(value)
    || /[. ]$/.test(value) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value)) {
    throw new Error('输出必须是普通 .rp 文件名，不能含路径、特殊字符或 Windows 保留名称');
  }
  return value;
}

// Bound allocations before passing a local document to the upstream codec.
function preflight(bytes, maxBytes) {
  if (bytes.length < 32 || bytes.length > maxBytes) throw new Error('文件为空、过短或超过读取上限');
  if (bytes[0] === 0xac && bytes[1] === 0xef) {
    if (bytes[2] !== 11) throw new Error('此原型仅支持 RP 11，拒绝尝试改写其他版本');
    const end = 8 + bytes.readUInt32LE(4);
    if (end > bytes.length || end < 12 || bytes[8] !== 1) throw new Error('不支持的工程头或 manifest');
    let offset = 9, value = 0, shift = 0, byte;
    do {
      if (offset >= end || shift > 28) throw new Error('manifest 长度编码异常');
      byte = bytes[offset++]; value += (byte & 127) * 2 ** shift; shift += 7;
    } while (byte & 128);
    if (value > 16 * 1024 * 1024) throw new Error('manifest 解压上限为 16 MiB');
  }
  let total = 0, records = 0;
  for (let offset = 4; offset + 18 <= bytes.length; offset++) {
    if (bytes[offset] !== 31 || bytes[offset + 1] !== 139 || bytes[offset + 2] !== 8) continue;
    const size = bytes.readUInt32LE(offset - 4);
    if (size < 18 || offset + size > bytes.length) continue;
    const rawSize = bytes.readUInt32LE(offset + size - 4);
    if (rawSize > 64 * 1024 * 1024) throw new Error('单条记录解压上限为 64 MiB');
    total += rawSize; records++;
    if (total > 256 * 1024 * 1024 || records > 2048) throw new Error('工程记录超出本原型容量');
    offset += size - 1;
  }
  if (!records) throw new Error('未找到原生工程记录');
}

function health(doc) {
  const warnings = doc.problems.filter(p => p.kind === 'duplicate-name');
  const problems = doc.problems.filter(p => p.kind !== 'duplicate-name');
  return { unparseable: doc.records.unparseable, danglingRefs: doc.counts.danglingRefs,
    problems, warnings, healthy: doc.records.unparseable === 0 && doc.counts.danglingRefs === 0 && problems.length === 0 };
}

export function widgets(doc) {
  const rows = [];
  const seen = new Set();
  const add = row => {
    const key = `${row.record}:${row.id}`;
    if (!seen.has(key)) { seen.add(key); rows.push(row); }
  };
  for (const p of doc.pages) for (const w of p.widgets) add({ ...w, page: p.name, record: p.record });
  for (const w of doc.containedWidgets ?? []) add({ ...w, page: w.page ?? null });
  return rows;
}

function describeWidget(w) {
  return { record: w.record, id: w.id, page: w.page, name: w.name ?? '', type: w.type,
    text: w.text ?? '', container: w.container ?? [], x: w.x, y: w.y, width: w.w, height: w.h };
}

function select(doc, selector) {
  const matches = widgets(doc).filter(w => w.record === selector.record && w.id === selector.id);
  if (matches.length !== 1) throw new Error(`元件定位不唯一：record=${selector.record}, id=${selector.id}`);
  return matches[0];
}

function snapshot(doc) { return widgets(doc).map(describeWidget); }
function same(value, expected, message) {
  if (JSON.stringify(value) !== JSON.stringify(expected)) throw new Error(message);
}

export class Workbench {
  constructor({ root = ROOT, policy, catalogRoot = ROOT, projectId = null } = {}) {
    this.root = fs.realpathSync(root);
    const config = path.join(this.root,'settings.json');
    this.policy = policy ?? {
      ...(fs.existsSync(config) ? JSON.parse(fs.readFileSync(config,'utf8').replace(/^\uFEFF/,'')) : {}),
      upstreamCommit: '473761e6a08f051e1666944db690332ef27a6038', allowedReadFiles: []
    };
    this.outputDir = path.join(this.root, 'outputs');
    this.maxBytes = Math.min(this.policy.maxInputBytes ?? 33554432, 33554432);
    this.catalogRoot = catalogRoot;
    this.projectId = projectId;
    if (projectId) this.outputDir = path.join(this.root, 'MCP输出');
  }

  forProject(project) {
    if (!project) return this;
    const projects = this.policy.projects ?? {};
    const configured = Object.hasOwn(projects,project) && projects[project];
    if (configured && (typeof configured.root !== 'string' || !path.isAbsolute(configured.root)))
      throw new Error('项目 root 必须指定绝对目录');
    if (!configured) throw new Error('订单未登记授权，不能按任意目录扩大范围');
    const resolved = path.resolve(configured.root), real = fs.realpathSync(resolved);
    if (fold(real) !== fold(resolved) || fs.lstatSync(resolved).isSymbolicLink()) throw new Error('订单根目录不能是符号链接或目录联接');
    if (!fs.statSync(real).isDirectory() || real === path.parse(real).root)
      throw new Error('请指定独立的工程文件夹');
    const catalog = fs.existsSync(path.join(this.catalogRoot,'catalog','catalog.json')) ?
      loadCatalog(this.catalogRoot) : {manifest:{files:{}}};
    return new Workbench({ root: real, catalogRoot: this.catalogRoot, projectId: project,
      policy: { ...this.policy, allowedReadFiles: [...(this.policy.allowedReadFiles ?? []),
        ...Object.values(catalog.manifest.files).map(e => path.join(catalog.directory, e.file))] } });
  }

  read(file, { projectOnly = false } = {}) {
    if (typeof file !== 'string' || !file) throw new Error('请提供工程路径');
    const resolved = path.resolve(this.root, file);
    if (!['.rp', '.rplib'].includes(path.extname(resolved).toLowerCase())) throw new Error('只读取 .rp / .rplib 文件');
    const real = fs.realpathSync(resolved);
    const permittedFile = (this.policy.allowedReadFiles ?? []).some(p => fold(path.resolve(p)) === fold(real));
    if (!within(this.root, real) && (projectOnly || !permittedFile)) throw new Error('该输入不在本项目或已允许的样例文件范围内');
    const stat = fs.statSync(real);
    if (!stat.isFile() || stat.size > this.maxBytes) throw new Error('输入不是普通文件或超过容量上限');
    const bytes = fs.readFileSync(real);
    preflight(bytes, this.maxBytes);
    const doc = readRp(bytes, { path: real });
    return { path: real, bytes, doc, sha256: sha256(bytes) };
  }

  getWorkflow() {
    return { name: 'Axure 文件 MCP', version: '0.3.2', mode: 'file-and-opt-in-background-validation', uiFallback: 'forbidden',
      backgroundValidation: { tools: ['get_native_environment','start_native_validation', 'get_native_validation','finish_native_validation'], limits:NATIVE_LIMITS,requiresExplicitOptIn: true,
        sequence: '另存副本 → 独立不可见桌面 → 原生保存重开 → 本地HTML → 官方回读截图 → 无界面浏览器运行内部跳转 → 正常关闭',
        scope: '参考环境 RP11 11.0.0.4150；普通页面、文字/形状/PNG、单个内部 OnClick 跳转；未验证复杂交互、RP8 和客户环境' },
      engine: { name: 'zee-rp', commit: this.policy.upstreamCommit, license: 'MIT' },
      root: this.root, outputDirectory: this.outputDir, allowedReadFiles: this.policy.allowedReadFiles,
      project: this.projectId, projects: Object.keys(this.policy.projects ?? {}),
      sequence: ['先确定订单、页面范围、原生版本与视觉方向', '每次调用显式传 project；不登记或切换其他订单',
        '仅自备兼容组件目录可新建：get_component_catalog → inspect_asset → build_document；增补：append_components → add_navigation',
        '修改：inspect_document → locate_widgets → 使用 sha256 与 record/id 另存',
        'verify_document → compare_documents；结构、兼容检查、视觉和原生验收分开记录'],
      safeguards: ['不覆盖已有文件', '原稿哈希前后核对', '修改前要求预期源文件哈希', '不提供原始 shell 参数', '失败批次不产生正式输出', '只写所选订单 MCP输出或维护 outputs'],
      operatingRule: '禁止鼠标键盘、剪贴板、快捷键和前台窗口控制。仅用户明确允许后台控件时调用 start_native_validation，并查询 get_native_validation 至结束；不得把排队当成通过。未验内容保持未验。',
      nativeAcceptance: '公开版的后台验收需要另行配置、明确授权并检查截图。每个新输出都要在自己的 RP 环境复核。',
      limitations: ['客户端是否加载须以实际工具发现和调用为准', '仅在明确允许后操作本次独立后台窗口；不操作用户现有窗口', '不修改正在打开的内存文档', '不调用剪贴板', '不支持 RP 8', '不是任意格式的完整写入器'] };
  }

  startNativeValidation(args) { return startNativeValidation(this,args); }
  getNativeValidation(args) { return getNativeValidation(this,args); }
  getNativeEnvironment() { return getNativeEnvironment(this); }
  finishNativeValidation(args) { return finishNativeValidation(this,args); }

  inspectDocument({ file }) {
    const input = this.read(file);
    return { path: input.path, sha256: input.sha256, bytes: input.bytes.length, counts: input.doc.counts,
      records: input.doc.records, health: health(input.doc),
      compatibility: path.extname(input.path).toLowerCase() === '.rp' ? checkCompatibility(input.bytes) : { profile: 'library-read-only', passed: null },
      pages: input.doc.pages.map(p => ({ name: p.name, record: p.record, counts: p.counts })),
      nativeAcceptance: '文件解析不能代替应用内验收' };
  }

  locateWidgets({ file, query = '', page, limit = 50, offset = 0 }) {
    const input = this.read(file);
    const matches = widgets(input.doc).filter(w => (!page || w.page === page)
      && (!query || `${w.name ?? ''}\n${w.text ?? ''}`.includes(query)));
    return { path: input.path, sha256: input.sha256, total: matches.length, offset,
      widgets: matches.slice(offset, offset + limit).map(describeWidget),
      nextOffset: offset + limit < matches.length ? offset + limit : null };
  }

  #healthy(doc) {
    if (!health(doc).healthy) throw new Error(`工程结构未通过检查：${JSON.stringify(health(doc))}`);
  }

  #begin({ file, expectedSha256, output }) {
    outputName(output);
    const input = this.read(file);
    if (path.extname(input.path).toLowerCase() !== '.rp') throw new Error('修改目标必须为 .rp 工程，元件库只读');
    if (input.sha256 !== expectedSha256.toLowerCase()) throw new Error('源文件已变化或哈希不匹配，请重新检查并定位元件');
    this.#healthy(input.doc);
    this.#compatible(input.bytes);
    if (fs.existsSync(this.outputDir)) {
      if (fs.lstatSync(this.outputDir).isSymbolicLink() || fs.realpathSync(this.outputDir) !== this.outputDir) throw new Error('输出目录不能是符号链接或目录联接');
    } else fs.mkdirSync(this.outputDir);
    const outputPath = path.join(this.outputDir, output);
    if (fs.existsSync(outputPath) || fs.existsSync(`${outputPath}.receipt.json`)) throw new Error('目标已经存在，请使用新的版本文件名');
    const stage = path.join(this.outputDir, `work-${randomUUID()}`);
    fs.mkdirSync(stage);
    const sourceCopy = path.join(stage, '00-source.rp');
    fs.writeFileSync(sourceCopy, input.bytes, { flag: 'wx' });
    return { input, outputPath, stage, sourceCopy };
  }

  #finish(tx, candidate, operation, details, assertEffect) {
    preflight(candidate, this.maxBytes);
    const doc = readRp(candidate);
    this.#healthy(doc);
    const compatibility = this.#compatible(candidate);
    assertEffect(doc);
    if (sha256(fs.readFileSync(tx.input.path)) !== tx.input.sha256) throw new Error('执行期间源文件发生变化，候选未发布；请重新读取');
    if (fs.realpathSync(this.root) !== this.root || fs.realpathSync(this.outputDir) !== this.outputDir) throw new Error('执行期间输出目录发生变化，未发布候选');
    for (const asset of details.assets ?? []) if (sha256(fs.readFileSync(asset.file)) !== asset.sha256) throw new Error('执行期间图片发生变化，未发布候选');
    fs.writeFileSync(tx.outputPath, candidate, { flag: 'wx' });
    const persisted = fs.readFileSync(tx.outputPath);
    if (sha256(persisted) !== sha256(candidate)) throw new Error('输出回读不一致，请停止使用该候选');
    const receipt = { operation, source: tx.input.path, sourceSha256: tx.input.sha256,
      output: tx.outputPath, outputSha256: sha256(persisted), sourceUnchanged: true,
      counts: doc.counts, health: health(doc), compatibility, details, project: this.projectId, createdAt: new Date().toISOString(),
      nativeAcceptance: '待此文件在 Axure 中打开、另存与重开验收',
      engineCommit: this.policy.upstreamCommit, workingCopies: tx.stage };
    fs.writeFileSync(`${tx.outputPath}.receipt.json`, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
    return receipt;
  }

  #compatible(bytes) {
    const result = checkCompatibility(bytes);
    if (!result.passed) throw new Error(`RP11 兼容模板检查未通过，未发布候选：${JSON.stringify(result.issues.slice(0, 12))}`);
    return result;
  }

  getComponentCatalog() {
    const c = loadCatalog(this.catalogRoot);
    return { sha256: c.sha256, version: c.manifest.version, components: c.manifest.components,
      icons: c.manifest.icons, evidence: c.manifest.evidence, units: c.manifest.units,
      outputDirectory: this.outputDir, project: this.projectId,
      limits: { pages: NATIVE_LIMITS.pages, componentsPerBatch: 250, pngBytes: 8 * 1024 * 1024, outputBytes: this.maxBytes },
      limitations: ['图标只复制几何到已验证模板；不克隆整份图标库对象', '图片为独立原生图片元件，按指定尺寸拉伸；请先准备合适比例 PNG', '新输出仍需单独原生验收'] };
  }

  readAsset(file, expectedSha256) {
    if (typeof file !== 'string' || !file || path.extname(file).toLowerCase() !== '.png') throw new Error('请提供当前订单内的 PNG 图片');
    const real = fs.realpathSync(path.resolve(this.root, file));
    if (!within(this.root, real)) throw new Error('图片不在当前订单范围内');
    const stat = fs.statSync(real);
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new Error('PNG 必须是普通文件且不超过 8 MiB');
    const bytes = fs.readFileSync(real), digest = sha256(bytes), info = pngInfo(bytes);
    if (expectedSha256 !== undefined && digest !== expectedSha256.toLowerCase()) throw new Error('图片哈希变化，请重新 inspect_asset');
    return { path: real, bytes, sha256: digest, info };
  }

  inspectAsset({ file }) {
    const { bytes, info, ...result } = this.readAsset(file);
    return { ...result, ...info };
  }

  #catalog(expected) {
    const catalog = loadCatalog(this.catalogRoot);
    if (catalog.sha256 !== expected.toLowerCase()) throw new Error('组件目录已变化，请重新 get_component_catalog');
    return catalog;
  }

  #compose(input, catalog, groups) {
    return appendComponents(input, catalog, groups, (file, digest) => {
      if (!digest) throw new Error('图片必须提供 assetSha256');
      return this.readAsset(file, digest);
    });
  }

  #assertComponents(doc, components) {
    for (const s of components) {
      const matches = widgets(doc).filter(w => w.page === s.page && w.name === s.name);
      if (matches.length !== 1) throw new Error('元件回读不唯一');
      same([matches[0].x, matches[0].y, matches[0].w, matches[0].h], [s.x, s.y, s.width, s.height], '新增元件位置尺寸回读不符');
      if (s.kind === 'text' && (matches[0].text ?? '') !== s.text) throw new Error('新增文字回读不符');
    }
  }

  buildDocument(args) {
    const catalog = this.#catalog(args.catalogSha256);
    const template = path.join(catalog.directory, catalog.manifest.files.blank.file);
    const tx = this.#begin({ file: template, expectedSha256: catalog.manifest.files.blank.sha256, output: args.output });
    const groups = args.pages.map(p => ({ page: p.name, components: [
      { kind: 'rectangle', name: '__page_background', x: 0, y: 0, width: p.width, height: p.height, fill: p.background ?? '#FFFFFF' }, ...p.components] }));
    const result = this.#compose(makePages(catalog, args.pages), catalog, groups);
    const candidate = applyNavigation(result.file, args.navigation ?? []);
    return this.#finish(tx, candidate, 'build_document', { catalogSha256: catalog.sha256, components: result.components, assets: result.assets,
      navigation: args.navigation ?? [], canvas: '页面背景定义设计范围；不设置设备视口' }, doc => {
      same(doc.pages.map(p => p.name), args.pages.map(p => p.name), '页面回读不一致');
      if (doc.counts.widgets !== result.components.length || doc.counts.actions !== (args.navigation ?? []).length) throw new Error('页面元件或跳转数量不一致');
      this.#assertComponents(doc, result.components);
    });
  }

  appendComponents(args) {
    const catalog = this.#catalog(args.catalogSha256), tx = this.#begin(args);
    const result = this.#compose(tx.input.bytes, catalog, args.pages);
    return this.#finish(tx, result.file, 'append_components', { catalogSha256: catalog.sha256, components: result.components, assets: result.assets }, doc => {
      if (doc.counts.widgets !== tx.input.doc.counts.widgets + result.components.length) throw new Error('新增元件数量异常');
      this.#assertComponents(doc, result.components);
      const old = new Set(snapshot(tx.input.doc).map(w => `${w.record}:${w.id}`));
      same(snapshot(doc).filter(w => old.has(`${w.record}:${w.id}`)), snapshot(tx.input.doc), '增补元件改变了原有内容');
    });
  }

  addNavigation(args) {
    const tx = this.#begin(args), candidate = applyNavigation(tx.input.bytes, args.links);
    return this.#finish(tx, candidate, 'add_navigation', { links: args.links }, doc => {
      same(snapshot(doc), snapshot(tx.input.doc), '添加跳转改变了元件内容或位置');
      if (doc.counts.actions !== tx.input.doc.counts.actions + args.links.length) throw new Error('跳转数量回读不一致');
    });
  }

  editText(args) {
    const tx = this.#begin(args);
    let current = tx.sourceCopy;
    const planned = new Map();
    for (let i = 0; i < args.edits.length; i++) {
      const edit = args.edits[i], key = `${edit.record}:${edit.id}`;
      if (planned.has(key)) throw new Error('一个批次不能重复修改同一元件');
      const target = select(tx.input.doc, edit);
      if (target.text !== edit.expectedText) throw new Error('元件当前文字不符合预期，请重新定位');
      planned.set(key, edit.text);
      const next = path.join(tx.stage, `${String(i + 1).padStart(2, '0')}-text.rp`);
      setRecordWidgetText(current, next, edit.record, edit.id, edit.text);
      current = next;
    }
    const expected = snapshot(tx.input.doc).map(w => planned.has(`${w.record}:${w.id}`)
      ? { ...w, text: planned.get(`${w.record}:${w.id}`) } : w);
    return this.#finish(tx, fs.readFileSync(current), 'edit_text', { changedWidgets: planned.size }, doc => {
      same(doc.counts, tx.input.doc.counts, '修改文字导致工程统计发生意外变化');
      same(snapshot(doc), expected, '回读内容与指定改字不一致，或其他元件发生变化');
    });
  }

  setRichText(args) {
    const tx = this.#begin(args);
    const before = select(tx.input.doc, args.target);
    if (before.text !== args.expectedText) throw new Error('元件当前文字不符合预期');
    const result = setWidgetRichText(tx.input.bytes, { record: args.target.record, widgetId: args.target.id, paragraphs: args.paragraphs });
    return this.#finish(tx, result.file, 'set_rich_text', { target: args.target, paragraphs: args.paragraphs }, doc => {
      const changed = select(doc, args.target);
      const expected = args.paragraphs.map(p => p.runs.map(r => r.text).join('')).join('\n');
      if ((changed.text ?? '').replace(/\n$/, '') !== expected.replace(/\n$/, '')) throw new Error('富文本回读与要求不符');
      same(snapshot(doc).filter(w => w.record !== args.target.record || w.id !== args.target.id),
        snapshot(tx.input.doc).filter(w => w.record !== args.target.record || w.id !== args.target.id), '其他元件发生意外变化');
      same([changed.x, changed.y, changed.w, changed.h], [before.x, before.y, before.w, before.h], '富文本修改意外改变了元件边界');
    });
  }

  duplicatePage(args) {
    const tx = this.#begin(args);
    const pages = tx.input.doc.pages.filter(p => p.name === args.page);
    if (pages.length !== 1) throw new Error('源页面名称必须唯一');
    if (tx.input.doc.pages.some(p => p.name.toLowerCase() === args.newPage.toLowerCase())) throw new Error('新页面名称已存在');
    const result = duplicatePage(tx.input.bytes, args.page, args.newPage);
    return this.#finish(tx, result.file, 'duplicate_page', result.report, doc => {
      if (doc.pages.length !== tx.input.doc.pages.length + 1) throw new Error('新增页面数量异常');
      const copy = doc.pages.find(p => p.name === args.newPage);
      if (!copy || copy.widgets.length !== pages[0].widgets.length) throw new Error('复制页面元件数量不符');
      for (const old of tx.input.doc.pages) {
        const now = doc.pages.find(p => p.name === old.name);
        same(now?.widgets, old.widgets, '复制页面改变了原页面');
      }
    });
  }

  cloneWidget(args) {
    const library = this.read(args.library);
    this.#healthy(library.doc);
    if (library.sha256 !== args.librarySha256.toLowerCase()) throw new Error('元件库哈希变化，请重新读取');
    const tx = this.#begin(args);
    const pages = tx.input.doc.pages.filter(p => p.name === args.page);
    if (pages.length !== 1 || pages[0].widgets.some(w => w.name === args.name)) throw new Error('目标页面不唯一或已有同名元件');
    const libraryCopy = path.join(tx.stage, 'library.rplib');
    fs.writeFileSync(libraryCopy, library.bytes, { flag: 'wx' });
    const candidate = path.join(tx.stage, '01-clone.rp');
    const report = cloneLibraryWidget(libraryCopy, tx.sourceCopy, candidate, {
      sourcePageName: args.libraryPage, targetPageName: args.page, name: args.name,
      x: args.x, y: args.y, width: args.width, height: args.height
    });
    if (sha256(fs.readFileSync(library.path)) !== library.sha256) throw new Error('操作期间元件库发生变化');
    const attached = reparentClonedWidget(fs.readFileSync(candidate), args.page, args.name);
    return this.#finish(tx, attached, 'clone_widget', { ...report, parentDiagramRepaired: true }, doc => {
      const added = doc.pages.find(p => p.name === args.page)?.widgets.filter(w => w.name === args.name);
      if (added?.length !== 1 || doc.counts.widgets !== tx.input.doc.counts.widgets + 1) throw new Error('新增元件数量异常');
      same([added[0].x, added[0].y, added[0].w, added[0].h], [args.x, args.y, args.width, args.height], '新增元件位置尺寸回读不符');
      const oldRows = snapshot(tx.input.doc);
      const remaining = snapshot(doc).filter(w => w.record !== pages[0].record || w.id !== added[0].id);
      same(remaining, oldRows, '新增元件时原页面发生意外变化');
    });
  }

  verifyDocument(args) {
    const input = this.read(args.file);
    const assertions = (args.expectTexts ?? []).map(expected => {
      const actual = select(input.doc, expected).text ?? '';
      return { ...expected, actual, matches: actual === expected.text };
    });
    return { ...this.inspectDocument(args), assertions,
      passed: health(input.doc).healthy && checkCompatibility(input.bytes).passed && assertions.every(a => a.matches),
      nativeAcceptance: '未通过本工具自动验证；需要 Axure 内实际打开及编辑保存' };
  }

  compareDocuments({ before, after }) {
    const a = this.read(before), b = this.read(after);
    const old = new Map(snapshot(a.doc).map(w => [`${w.record}:${w.id}`, w]));
    const now = new Map(snapshot(b.doc).map(w => [`${w.record}:${w.id}`, w]));
    const differences = [];
    for (const key of new Set([...old.keys(), ...now.keys()])) {
      if (JSON.stringify(old.get(key)) !== JSON.stringify(now.get(key))) differences.push({ key, before: old.get(key) ?? null, after: now.get(key) ?? null });
    }
    return { beforeSha256: a.sha256, afterSha256: b.sha256, beforeHealth: health(a.doc), afterHealth: health(b.doc),
      differences, scope: '按当前 record/id 比较文本、名称、类型、位置和尺寸；复制页面或改变记录结构后需重新定位，不代表完整视觉差异' };
  }
}
