// The behaviour of the documentation site: the selected Moodle version, colour mode and Didactika theme, the examples drawn with the CSS of that
// version, the icons of each version, and an inspector that measures anything inside an example and shows its code.
import './colour';
import {installBehaviours} from './behaviours';
import {installRipple} from './ripple';
import {installMultiSelects} from './multi-select';
import {installTips} from './tooltips';
import {installSelectMenus} from './select-menu';
import {$, $$, readJson} from './dom';
import {DIDACTIKA, contrast, grade, hex, parse, styleElements, themeCss, toHex} from './theme';
import type {Rgba} from './theme';
import {toBootstrap4} from '../lib/bootstrap4';

/** One Moodle version as `Base.astro` embeds it in the page. */
interface VersionInfo { id: string; moodle: string; label: string; bootstrap: string; icons: string; darkMode: boolean; support: string }
/** What the page embeds for the scripts: the versions, the language and every text of the interface. */
interface Config { versions: VersionInfo[]; lang: string; ui: Record<string, string> }
type Mode = 'light' | 'dark';
type InspectorTab = 'design' | 'code' | 'edit';
type Direction = 'up' | 'prev' | 'next' | 'down';
/** Moodle icon id -> version id -> the Font Awesome name that version draws it with. */
type IconMap = Record<string, Record<string, string>>;
/** An element of an example that the inspector has edited remembers what it changed. */
type Editable = HTMLElement & {_dsEdits?: Record<string, string>; _dsHistory?: [string, string | null][]};
type Disableable = HTMLElement & {disabled: boolean};

const escapeHtml = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const canDisable = (el: HTMLElement): el is Disableable => 'disabled' in el;
/** A computed style or an inline style read and written by property name. */
const named = (style: CSSStyleDeclaration): Record<string, string> => style as unknown as Record<string, string>;

const config = readJson<Config>('ds-config') as Config;
const text = config.ui;
const root = document.documentElement;
const state: {version: string; mode: Mode | null; brand: boolean; themeVersion: string; systemVersion: string; designer: boolean; itab: InspectorTab} = {
    version: root.dataset.version ?? (config.versions[0] as VersionInfo).id,
    mode: (root.dataset.theme as Mode | undefined) || null,
    brand: root.dataset.brand === '1',
    themeVersion: root.dataset.themeVersion ?? '0.1',
    systemVersion: root.dataset.systemVersion ?? '1.0.0',
    designer: root.dataset.designer === '1',
    itab: 'design',
};
const versionOf = (id: string): VersionInfo => {
    const found = config.versions.find((v) => v.id === id);
    if (!found) { throw new Error(`Unknown Moodle version: ${id}`); }
    return found;
};
const store = (key: string, value: string | null): void => {
    try { if (value === null) { localStorage.removeItem(key); } else { localStorage.setItem(key, value); } } catch (error) { /* optional */ }
};
/** The groups of the design tab the reader has folded. */
const closedGroups = (): string[] => {
    try { return JSON.parse(localStorage.getItem('ds-insp-closed') ?? '[]') as string[]; } catch (error) { return []; }
};
const styles = styleElements();

// ---------------------------------------------------------------- icons: the Moodle icon id of a pix icon, drawn with the Font Awesome of the version
let iconMap: IconMap | null = null;
const iconClass = (pix: string, version: VersionInfo): string | null => {
    const value = iconMap?.[pix]?.[version.id];
    if (!value) { return null; }
    if (version.icons === 'fa4') { return `fa fa-${value}`; }
    return /^(regular|brands) /.test(value) ? `fa-${value}` : `fa-solid fa-${value}`;
};
/** An icon of an example may name the Moodle icon a version uses instead, when that version has no icon with the first id
 * (`<i data-pix="t/angles-left" data-pix-v41="t/left">`): the example of that version, and its code, use that one. */
const iconsFor = (html: string, version: VersionInfo): string => html.replace(/<i\b[^>]*>/g, (tag) => {
    const other = new RegExp(`\\sdata-pix-${version.id}="([^"]*)"`).exec(tag)?.[1];
    const clean = tag.replace(/\sdata-pix-v\d+="[^"]*"/g, '');
    return other ? clean.replace(/data-pix="[^"]*"/, `data-pix="${other}"`) : clean;
});
const drawIcons = (scope: ParentNode, version: VersionInfo): void => {
    $$('[data-pix]', scope).forEach((icon) => {
        const pix = icon.getAttribute(`data-pix-${version.id}`) ?? icon.dataset.pix ?? '';
        const classes = iconClass(pix, version);
        icon.className = `icon fa-fw ${classes ?? 'ds-icon-missing'}`;
        icon.title = classes ? '' : `${pix}: ${text.unavailable}`;
    });
};

// ---------------------------------------------------------------- code view
const pretty = (html: string): string => {
    const lines: string[] = [];
    let depth = 0;
    let line = '';
    const inline = /^<\/?(i|span|b|strong|code|small|em|abbr|kbd|a|label)\b/;
    const flush = (): void => { if (line.trim()) { lines.push('  '.repeat(Math.max(depth, 0)) + line.trim()); } line = ''; };
    for (const token of html.replace(/>\s+</g, '><').split(/(<[^>]+>)/).filter((t) => t.trim() !== '')) {
        if (!token.startsWith('<') || inline.test(token)) { line += token; continue; }
        if (token.startsWith('</')) { flush(); depth -= 1; lines.push('  '.repeat(Math.max(depth, 0)) + token); continue; }
        flush();
        lines.push('  '.repeat(depth) + token);
        if (!/\/>$/.test(token) && !/^<(input|img|br|hr|meta|link)\b/.test(token)) { depth += 1; }
    }
    flush();
    const joined: string[] = [];
    for (let i = 0; i < lines.length; i += 1) {
        const [a, b, c] = [lines[i] as string, lines[i + 1], lines[i + 2]];
        if (b !== undefined && c !== undefined && /^\s*<(?!\/)[^>]+>$/.test(a) && !/^\s*</.test(b) && /^\s*<\//.test(c)) {
            joined.push(a + b.trim() + c.trim());
            i += 2;
        } else {
            joined.push(a);
        }
    }
    return joined.join('\n');
};
/** One pass over the tags: the name, then each attribute, so the markup added for the colours is never read again. */
const highlight = (code: string): string => escapeHtml(code).replace(/&lt;(\/?)([\w-]+)([\s\S]*?)(\/?)&gt;/g, (_match: string, slash: string, name: string, attrs: string, self: string) => {
    const marked = attrs.replace(/([\w:-]+)(?:(=)("[^"]*"))?/g, (_m: string, n: string, eq: string | undefined, v: string | undefined) => `<span class="tok-a">${n}</span>${eq ?? ''}${v === undefined ? '' : `<span class="tok-v">${v}</span>`}`);
    return `&lt;${slash}<span class="tok-t">${name}</span>${marked}${self}&gt;`;
});

// ---------------------------------------------------------------- examples
const frames = $$('.ds-frame[data-example]');
frames.forEach((frame) => { frame.dataset.source = frame.innerHTML; });
const bs5 = (): boolean => versionOf(state.version).bootstrap.startsWith('5');

const whenStyled = (callback: () => void): void => {
    const link = $<HTMLLinkElement>(`[data-version-css="${state.version}"]`);
    if (!link || link.sheet) { callback(); } else { link.addEventListener('load', callback, {once: true}); }
};

const applyBrand = (): void => {
    styles.brand.textContent = state.brand ? themeCss(DIDACTIKA, '.ds-v-scope.ds-themed', bs5()) : '';
    $$('.ds-v-scope').forEach((el) => el.classList.toggle('ds-themed', state.brand));
    $$('[data-brand-toggle]').forEach((b) => b.setAttribute('aria-pressed', String(state.brand)));
    root.dataset.brand = state.brand ? '1' : '0';
    root.dataset.themeVersion = state.themeVersion;
    const themeLabel = $('#ds-themever-label');
    if (themeLabel) { themeLabel.textContent = `v${state.themeVersion}`; }
    $$('#ds-themever [data-theme-version]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.themeVersion === state.themeVersion)));
    $$<HTMLElement>('#ds-sysver [data-system-version]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.systemVersion === state.systemVersion)));
    $$<HTMLElement>('[data-theme-banner-version]').forEach((b) => { b.textContent = `v${state.themeVersion}`; });
};

const apply = (): void => {
    const version = versionOf(state.version);
    const dark = state.mode ? state.mode === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    root.dataset.version = state.version;
    $$<HTMLLinkElement>('[data-version-css]').forEach((link) => { link.media = link.dataset.versionCss === state.version ? 'all' : 'not all'; });
    const label = $('#ds-version-label');
    if (label) { label.innerHTML = version.label.replace(/^Moodle /, '<span class="ds-vl">Moodle </span>'); }
    $$('#ds-version [data-version]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.version === state.version)));
    $$('[data-pick-version]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.pickVersion === state.version)));
    $$('[data-set-mode]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.setMode === (state.mode ?? 'system'))));
    $$('.ds-vb').forEach((b) => b.classList.toggle('is-current', (b.dataset.v ?? '').split(' ').includes(state.version)));
    if (state.mode) { root.dataset.theme = state.mode; } else { delete root.dataset.theme; }

    $$('.ds-v-scope').forEach((el) => {
        config.versions.forEach((v) => el.classList.toggle(`ds-${v.id}`, v.id === state.version));
        if (version.darkMode) { el.setAttribute('data-bs-theme', dark ? 'dark' : 'light'); } else { el.removeAttribute('data-bs-theme'); }
    });
    frames.forEach((frame) => {
        const source = frame.dataset.source ?? '';
        const shown = iconsFor(version.bootstrap.startsWith('4') ? (frame.dataset.sourceBs4 ?? toBootstrap4(source)) : source, version);
        frame.innerHTML = shown;
        const block = frame.closest('.ds-example');
        const note = block?.querySelector<HTMLElement>('.ds-nodark');
        if (note) { note.hidden = version.darkMode || !dark; }
        // The code shows the Moodle call for an icon, not the Font Awesome class that one version draws it with.
        const code = block?.querySelector('.ds-source code');
        if (code) { code.innerHTML = highlight(pretty(shown.replace(/<i [^>]*data-pix="([^"]*)"[^>]*><\/i>/g, '{{#pix}}$1, core{{/pix}}'))); }
    });
    const node = $('#ds-icons-data');
    if (node?.textContent && !iconMap) { iconMap = JSON.parse(node.textContent) as IconMap; }
    drawIcons(document, version);
    applyBrand();
    $$('.ds-toc a').forEach((a) => {
        const heading = document.getElementById(decodeURIComponent((a.getAttribute('href') ?? '#').slice(1)));
        const item = a.closest('li');
        if (item) { item.hidden = !heading || heading.getClientRects().length === 0; }
    });
    // Everything that is read from the CSS waits until the stylesheet of the version is there.
    whenStyled(() => {
        renderMeasures();
        renderIcons();
        document.dispatchEvent(new CustomEvent('ds:render', {detail: {version: state.version, dark: version.darkMode && dark}}));
    });
    clearSelection();
};

// ---------------------------------------------------------------- sizes, measured from the CSS of the version
const px = (v: string): string => (v === '0px' ? '0' : v);
const both = (v: string): string => (v.endsWith('px') && parseFloat(v) !== 0 ? `${v} · ${+(parseFloat(v) / 16).toFixed(4)}rem` : px(v));
const MEASURES: Record<string, (cs: CSSStyleDeclaration, el: HTMLElement) => string> = {
    Height: (_cs, el) => `${Math.round(el.getBoundingClientRect().height * 100) / 100}px`,
    Padding: (cs) => [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map(px).join(' '),
    'Font size': (cs) => both(cs.fontSize),
    'Line height': (cs) => px(cs.lineHeight),
    Weight: (cs) => cs.fontWeight,
    Family: (cs) => (cs.fontFamily.split(',')[0] ?? '').replace(/"/g, ''),
    Radius: (cs) => px(cs.borderTopLeftRadius),
    Border: (cs) => `${px(cs.borderTopWidth)} ${cs.borderTopStyle}`,
    Shadow: (cs) => (cs.boxShadow === 'none' ? 'none' : cs.boxShadow),
    Gap: (cs) => px(cs.columnGap && cs.columnGap !== 'normal' ? cs.columnGap : '0px'),
};
const renderMeasures = (): void => {
    $$('[data-measure-table]').forEach((host) => {
        const example = $(`[data-example="${host.dataset.measureTable}"]`);
        const props = (host.dataset.props ?? '').split(',');
        const rows = example ? $$('[data-measure]', example).map((el) => {
            const cs = getComputedStyle(el);
            return `<tr><td><b>${escapeHtml(el.dataset.measure ?? '')}</b></td>${props.map((p) => `<td class="num">${MEASURES[p]?.(cs, el) ?? ''}</td>`).join('')}</tr>`;
        }) : [];
        host.innerHTML = rows.length
            ? `<div class="ds-table-wrap"><table><thead><tr><th></th>${props.map((p) => `<th>${p}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>` : '';
    });
};

// ---------------------------------------------------------------- icon grid: only the icons the selected version has
const renderIcons = (): void => {
    const host = $('[data-icon-grid]');
    const map = iconMap;
    if (!host || !map) { return; }
    const version = versionOf(state.version);
    const nameIn = (id: string): string => map[id]?.[state.version] ?? '';
    const query = ($<HTMLInputElement>('#ds-icon-filter')?.value || '').trim().toLowerCase();
    const ids = Object.keys(map);
    const here = ids.filter((id) => nameIn(id));
    const shown = here.filter((id) => !query || id.includes(query) || nameIn(id).includes(query));
    host.innerHTML = shown.map((id) => {
        const classes = iconClass(id, version);
        return `<button type="button" class="ds-icon" data-copy-id="${id}" title="${id}"><i class="icon ${classes}" aria-hidden="true"></i><span class="n">${id}</span><span class="c">${nameIn(id)}</span></button>`;
    }).join('');
    const meta = $('#ds-icon-meta');
    if (meta) { meta.textContent = `${query ? `${shown.length} / ` : ''}${here.length} ${text.inVersion} · ${ids.length} ${text.inTotal}`; }
};

// ---------------------------------------------------------------- inspector: design, code and edit
const rail = $('#ds-rail') ?? document.createElement('div');
const body = $('#ds-insp-body') ?? document.createElement('div');
const layer = document.body.appendChild(document.createElement('div'));
layer.className = 'ds-layer';
let hoverBox: HTMLElement | null = null;
/** The inspector needs a pointer and room beside the page: on a phone it is off, whatever was chosen. */
const phone = matchMedia('(max-width: 860px)');
const designerOn = (): boolean => state.designer && !phone.matches;
let selected: Editable | null = null;
let path: Editable[] = [];

const describe = (el: Element): string => el.tagName.toLowerCase() + [...el.classList].filter((c) => !c.startsWith('ds-')).map((c) => `.${c}`).join('');
const inFrame = (el: Element | null): boolean => Boolean(el && el.closest('.ds-frame') && !el.classList.contains('ds-frame'));
const clearSelection = (): void => {
    selected = null;
    path = [];
    layer.innerHTML = '';
    rail.dataset.rail = designerOn() ? 'idle' : 'toc';
    body.innerHTML = `<div class="ds-insp-idle"><b>${text.inspectHint}</b><ul><li>${text.inspectTipClick}</li><li>${text.inspectTipKeys}</li><li>${text.inspectTipEdit}</li></ul></div>${customCssBlock(null)}`;
};
/** Turns the inspector on or off for the whole site. Off, the components of the examples can be used like any other. */
const applyDesigner = (): void => {
    root.dataset.designer = designerOn() ? '1' : '0';
    $$('[data-designer-toggle]').forEach((b) => b.setAttribute('aria-pressed', String(designerOn())));
    if (hoverBox) { hoverBox.hidden = true; }
    clearSelection();
    applyCustomCss();
};
const drawSelection = (): void => {
    layer.innerHTML = '';
    if (!selected || !document.contains(selected)) { return; }
    const r = selected.getBoundingClientRect();
    const cs = named(getComputedStyle(selected));
    // The marks stay inside the canvas of the example: when the element scrolls out of it, they go with it.
    const area = (selected.closest('.ds-canvas') || document.body).getBoundingClientRect();
    layer.style.clipPath = `inset(${Math.max(area.top, 0)}px ${Math.max(innerWidth - area.right, 0)}px ${Math.max(innerHeight - area.bottom, 0)}px ${Math.max(area.left, 0)}px)`;
    const add = (cls: string, x: number, y: number, w: number, h: number): HTMLElement => {
        const d = document.createElement('div');
        d.className = cls;
        Object.assign(d.style, {left: `${x}px`, top: `${y}px`, width: `${Math.max(w, 0)}px`, height: `${Math.max(h, 0)}px`});
        layer.appendChild(d);
        return d;
    };
    const sides = ['Top', 'Right', 'Bottom', 'Left'];
    const [pt, pr, pb, pl] = sides.map((s) => parseFloat(cs[`padding${s}`] as string)) as [number, number, number, number];
    const [bt, br, bb, bl] = sides.map((s) => parseFloat(cs[`border${s}Width`] as string)) as [number, number, number, number];
    const [mt, mr, mb, ml] = sides.map((s) => Math.max(parseFloat(cs[`margin${s}`] as string) || 0, 0)) as [number, number, number, number];
    // margin, padding, then the box and its size
    add('ds-sel-mar', r.left - ml, r.top - mt, r.width + ml + mr, mt);
    add('ds-sel-mar', r.left - ml, r.bottom, r.width + ml + mr, mb);
    add('ds-sel-mar', r.left - ml, r.top, ml, r.height);
    add('ds-sel-mar', r.right, r.top, mr, r.height);
    add('ds-sel-pad', r.left + bl, r.top + bt, r.width - bl - br, pt);
    add('ds-sel-pad', r.left + bl, r.bottom - bb - pb, r.width - bl - br, pb);
    add('ds-sel-pad', r.left + bl, r.top + bt + pt, pl, r.height - bt - bb - pt - pb);
    add('ds-sel-pad', r.right - br - pr, r.top + bt + pt, pr, r.height - bt - bb - pt - pb);
    add('ds-sel-box', r.left, r.top, r.width, r.height);
    const tag = add('ds-sel-tag', r.left, Math.max(r.top - 18, 60), 0, 0);
    tag.style.width = tag.style.height = 'auto';
    tag.textContent = `${Math.round(r.width * 10) / 10} × ${Math.round(r.height * 10) / 10}`;
};

/** The HTML of an element as a plugin would write it: without the attributes and classes of this site, icons as Moodle calls. */
const cleanHtml = (el: HTMLElement): string => {
    const clone = el.cloneNode(true) as HTMLElement;
    if (clone.matches('[data-pix]')) { return `{{#pix}}${clone.dataset.pix}, core{{/pix}}`; }
    $$('[data-pix]', clone).forEach((node) => node.replaceWith(document.createTextNode(`{{#pix}}${node.dataset.pix}, core{{/pix}}`)));
    [clone, ...$$('*', clone)].forEach((node) => {
        if (node.dataset?.ddTitle !== undefined) { node.setAttribute('title', node.dataset.ddTitle); }
        node.removeAttribute('data-dd-title');
        node.removeAttribute('aria-describedby');
        [...node.attributes].forEach((a) => { if (/^data-(measure|example|source|pix|copy|lab|colour|bs-theme)/.test(a.name)) { node.removeAttribute(a.name); } });
        const kept = (node.getAttribute('class') ?? '').split(/\s+/).filter((c) => c && !c.startsWith('ds-'));
        if (kept.length) { node.setAttribute('class', kept.join(' ')); } else { node.removeAttribute('class'); }
    });
    return clone.outerHTML;
};

/** A rule of the stylesheets of the page that matches an element, with the sheet it comes from. */
interface MatchedRule { from: string; parts: string[]; style: CSSStyleDeclaration }

/** The rules of the stylesheets of the page that match an element, in the order the cascade reads them (the last one wins). */
const matchedRules = (el: HTMLElement): MatchedRule[] => {
    const version = versionOf(state.version);
    const sources: [CSSStyleSheet, string][] = [];
    [...document.styleSheets].forEach((sheet) => {
        const node = sheet.ownerNode as HTMLElement | null;
        if (!node) { return; }
        if (node.dataset?.versionCss === state.version) { sources.push([sheet, version.label]); }
        if (node.id === 'ds-didactika') { sources.push([sheet, text.didactikaLayer as string]); }
        if (node.id === 'ds-brand-style') { sources.push([sheet, text.brandTheme as string]); }
        if (node.id === 'ds-lab-style') { sources.push([sheet, 'Lab']); }
        if (node.id === 'ds-custom-style') { sources.push([sheet, text.customCss as string]); }
    });
    const out: MatchedRule[] = [];
    const walk = (rules: CSSRuleList, from: string): void => {
        for (const rule of rules) {
            if (rule instanceof CSSStyleRule) {
                const parts = rule.selectorText.split(/,\s*(?=\.ds-v)/).filter((s) => {
                    if (/\.ds-is-(hover|focus|active)/.test(s) && !/ds-is-/.test(el.className)) { return false; }
                    try { return el.matches(s); } catch (error) { return false; }
                });
                if (parts.length) { out.push({from, parts, style: rule.style}); }
            } else if (rule instanceof CSSMediaRule) {
                if (matchMedia(rule.conditionText ?? rule.media.mediaText).matches) { walk(rule.cssRules, from); }
            } else if (rule instanceof CSSSupportsRule) {
                if (CSS.supports(rule.conditionText)) { walk(rule.cssRules, from); }
            } else if ('cssRules' in rule && !(rule instanceof CSSKeyframesRule) && !(rule instanceof CSSFontFaceRule)) {
                walk((rule as CSSGroupingRule).cssRules, from);
            }
        }
    };
    sources.forEach(([sheet, from]) => { try { walk(sheet.cssRules, from); } catch (error) { /* a sheet from another origin cannot be read */ } });
    return out.reverse();
};
const stripScope = (selector: string): string => selector.replace(/\.ds-frame\.ds-v-scope\s?|\.ds-v\d+\.ds-(themed|lab)\s?|\.ds-v-scope\.ds-(themed|lab)\s?|\.ds-v-scope\s?|\.ds-v\d+\s?/g, '').trim() || ':scope';

const codePane = (el: HTMLElement): string => {
    const rules = matchedRules(el);
    const classes = [...el.classList].filter((c) => !c.startsWith('ds-'));
    const owns = (c: string): number => rules.filter((r) => r.parts.some((p) => new RegExp(`\\.${c.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}(?![\\w-])`).test(p))).length;
    // The last levels only: a long chain of plain divs says nothing, and a step can be clicked to select it.
    const from = Math.max(path.length - 4, 0);
    const chain = (from ? '<span>…</span>' : '') + path.slice(from).map((node, i) => `<button type="button" data-ipath="${from + i}" class="${node === el ? 'is-here' : ''}">${escapeHtml(describe(node))}</button>`).join('<span>›</span>');
    const html = pretty(cleanHtml(el)).split('\n');
    const htmlShown = html.slice(0, 60).join('\n') + (html.length > 60 ? `\n… ${html.length - 60} ${text.moreLines}` : '');
    const decl = (style: CSSStyleDeclaration): string => {
        const items: string[] = [];
        for (let i = 0; i < style.length; i += 1) {
            const prop = style[i] as string;
            items.push(`<span class="p">${escapeHtml(prop)}</span>: <span class="v">${escapeHtml(style.getPropertyValue(prop))}</span>${style.getPropertyPriority(prop) ? ' !important' : ''};`);
        }
        return items.slice(0, 14).join('<br>') + (items.length > 14 ? `<br><em>+${items.length - 14}</em>` : '');
    };
    const css = rules.slice(0, 60).map((r) => `<div class="ds-rule-css"><div class="s">${escapeHtml(r.parts.map(stripScope).join(', '))}<span class="f">${escapeHtml(r.from)}</span></div><div class="d">${decl(r.style)}</div></div>`).join('');
    return `<div class="ds-chain">${chain}</div>
      <h3>${text.htmlHeading}<button type="button" class="ds-mini" data-copy-code="html">${text.copy}</button></h3>
      <pre class="ds-source ds-insp-pre"><code id="ds-insp-html">${highlight(htmlShown)}</code></pre>
      <h3>${text.classesHeading}</h3>
      <div class="ds-class-list">${classes.length ? classes.map((c) => `<span class="ds-class"><b>.${escapeHtml(c)}</b><i>${owns(c)}</i></span>`).join('') : `<span class="ds-insp-empty">${text.noClasses}</span>`}</div>
      <h3>${text.cssHeading} · ${rules.length}<button type="button" class="ds-mini" data-copy-code="css">${text.copy}</button></h3>
      <div class="ds-css-list" id="ds-insp-css">${css || `<p class="ds-insp-empty">${text.noRules}</p>`}${rules.length > 60 ? `<p class="ds-insp-empty">… ${rules.length - 60} ${text.moreRules}</p>` : ''}</div>`;
};

/** The colour an element is really drawn on: the first ancestor with an opaque background. */
const backdrop = (el: HTMLElement): Rgba => {
    for (let node: HTMLElement | null = el; node; node = node.parentElement) {
        const c = parse(getComputedStyle(node).backgroundColor);
        if (c && c.a > 0.99) { return c; }
    }
    return {r: 255, g: 255, b: 255, a: 1};
};
const ARIA_ROLES: Record<string, string> = {a: 'link', button: 'button', select: 'combobox', textarea: 'textbox', ul: 'list', ol: 'list', li: 'listitem', table: 'table', nav: 'navigation', img: 'img', h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading', progress: 'progressbar'};
const INPUT_ROLES: Record<string, string> = {checkbox: 'checkbox', radio: 'radio', range: 'slider', submit: 'button', button: 'button'};
const roleOf = (el: HTMLElement): string => {
    const explicit = el.getAttribute('role');
    if (explicit) { return explicit; }
    if (el.tagName === 'INPUT') { return INPUT_ROLES[(el as HTMLInputElement).type] ?? 'textbox'; }
    if (el.tagName === 'A' && !el.hasAttribute('href')) { return 'generic'; }
    return ARIA_ROLES[el.tagName.toLowerCase()] ?? 'generic';
};
const nameOf = (el: HTMLElement): string => (el.getAttribute('aria-label') || (el as HTMLInputElement).labels?.[0]?.textContent || el.getAttribute('title') || el.getAttribute('placeholder') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60);

const designPane = (el: HTMLElement): string => {
    const cs = getComputedStyle(el);
    const caps = capabilitiesOf(el);
    const values = named(cs);
    const r = el.getBoundingClientRect();
    const round = (v: string | number): number => Math.round(parseFloat(String(v)) * 10) / 10 || 0;
    const four = (name: string): number[] => ['Top', 'Right', 'Bottom', 'Left'].map((s) => round(values[name === 'border' ? `border${s}Width` : `${name}${s}`] as string));
    const inner = (axis: 'w' | 'h'): number => {
        const [x, y] = axis === 'w' ? ['Left', 'Right'] : ['Top', 'Bottom'];
        const total = axis === 'w' ? r.width : r.height;
        return Math.round((total - parseFloat(values[`padding${x}`] as string) - parseFloat(values[`padding${y}`] as string) - parseFloat(values[`border${x}Width`] as string) - parseFloat(values[`border${y}Width`] as string)) * 10) / 10;
    };
    const ring = (cls: string, label: string, v: number[], content: string): string => `<div class="bm ${cls}"><span class="k">${label}</span><b class="t">${v[0]}</b><b class="r">${v[1]}</b><b class="b">${v[2]}</b><b class="l">${v[3]}</b>${content}</div>`;
    const box = ring('bm-margin', 'margin', four('margin'), ring('bm-border', 'border', four('border'), ring('bm-padding', 'padding', four('padding'), `<div class="bm-content">${inner('w')} × ${inner('h')}</div>`)));

    const dot = (c: string): string => `<span class="ds-dot" style="background:${c}"></span>`;
    const row = (k: string, v: string, copyValue: string): string => `<div class="ds-prop"><span>${k}</span><button type="button" class="ds-val" data-copy-id="${escapeHtml(copyValue)}" title="${text.copy}">${v}</button></div>`;
    const group = (title: string | undefined, rows: string[]): string => `<details class="ds-pgroup" data-pgroup="${title}"${closedGroups().includes(String(title)) ? '' : ' open'}><summary><h3>${title}</h3></summary>${rows.join('')}</details>`;
    const ink = parse(cs.color);
    const ratio = ink ? contrast(ink, backdrop(el)) : 0;
    const focusable = el.matches('a[href], button, input, select, textarea, [tabindex]') && !(canDisable(el) && el.disabled);
    const bg = cs.backgroundColor === 'rgba(0, 0, 0, 0)' ? null : cs.backgroundColor;
    const radius = [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius].map(px).join(' ');
    const border = parseFloat(cs.borderTopWidth) ? `${px(cs.borderTopWidth)} ${cs.borderTopStyle} ${toHex(cs.borderTopColor)}` : 'none';
    const fontFamily = (cs.fontFamily.split(',')[0] ?? '').replace(/"/g, '');
    return `<div class="ds-bm" aria-label="Box model">${box}</div>
      ${group(text.groupLayout, [
        row('Size', `${round(r.width)} × ${round(r.height)}`, `${round(r.width)}px ${round(r.height)}px`),
        row('Display', cs.display + (cs.display.includes('flex') ? ` · gap ${px(cs.columnGap === 'normal' ? '0px' : cs.columnGap)}` : ''), cs.display),
      ])}
      ${!caps.text ? '' : group(text.groupType, [
        row('Font', escapeHtml(fontFamily), fontFamily),
        row('Size', both(cs.fontSize), cs.fontSize),
        row('Weight · line', `${cs.fontWeight} · ${px(cs.lineHeight)}`, `${cs.fontWeight}`),
        row('Text', `${dot(cs.color)}${toHex(cs.color)}`, toHex(cs.color)),
      ])}
      ${!(bg || caps.fill) ? '' : group(text.groupFill, [row('Background', bg ? `${dot(bg)}${toHex(bg)}` : 'none', bg ? toHex(bg) : 'none')])}
      ${!(parseFloat(cs.borderTopWidth) || caps.radius) ? '' : group(text.groupStroke, [row('Border', escapeHtml(border), border), row('Radius', radius, radius)])}
      ${cs.boxShadow === 'none' ? '' : group(text.groupEffects, [row('Shadow', cs.boxShadow === 'none' ? 'none' : escapeHtml(cs.boxShadow), cs.boxShadow)])}
      <details class="ds-pgroup" data-pgroup="a11y"${closedGroups().includes('a11y') ? '' : ' open'}><summary><h3>${text.a11y}</h3></summary>
        <div class="ds-prop"><span>${text.a11yRole}</span><span class="ds-chipx">${roleOf(el)}</span></div>
        <div class="ds-prop"><span>${text.a11yName}</span><span class="ds-val-text">${escapeHtml(nameOf(el)) || '—'}</span></div>
        <div class="ds-prop"><span>${text.a11yFocus}</span><span class="ds-chipx" data-pass="${focusable ? 'yes' : 'no'}">${focusable ? text.yes : text.no}</span></div>
        <div class="ds-prop"><span>${text.a11yContrast}</span>${(el.textContent ?? '').trim() ? `<span class="ds-ratio" data-pass="${ratio >= 4.5 ? 'yes' : 'no'}">${ratio.toFixed(1)}:1 ${grade(ratio)}</span>` : '<span class="ds-val-text">—</span>'}</div>
      </details>`;
};

// What can be changed on an element, and how the value is read from and written to it. Only what makes sense for the element is offered: an
// icon has a colour and a size, a plain text has no background, a box has padding, a thing that cannot be pressed has no states.
type EditKind = 'colour' | 'weight' | 'px';
const EDITS: [string, string, EditKind][] = [
    ['color', 'textColour', 'colour'],
    ['fontSize', 'fontSize', 'px'],
    ['fontWeight', 'weight', 'weight'],
    ['backgroundColor', 'background', 'colour'],
    ['borderColor', 'borderColour', 'colour'],
    ['borderWidth', 'borderWidth', 'px'],
    ['borderRadius', 'radius', 'px'],
    ['padding', 'padding', 'px'],
];
const RANGES: Record<string, number> = {fontSize: 48, borderWidth: 8, borderRadius: 40, padding: 48};
const kebab = (prop: string): string => prop.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
const STATES: [string, string][] = [['ds-is-hover', 'stateHover'], ['ds-is-focus', 'stateFocus'], ['ds-is-active', 'statePressed']];

/** What the inspector offers for an element. */
interface Capabilities { fields: string[]; states: boolean; disable: boolean; text: boolean; fill: boolean; radius: boolean }
const COMPONENT = '.btn, .badge, .alert, .card, .toast, .progress, .progress-bar, .list-group-item, .dropdown-menu, .modal-content, .form-control, .form-select, .form-check-input, .page-link, .nav-link, .icon-box, .table-sort, .dropdown-item, .navbar';
const INTERACTIVE = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, [tabindex], .btn, .page-link, .nav-link, .dropdown-item, .list-group-item-action, .table-sort';
const capabilitiesOf = (el: HTMLElement): Capabilities => {
    const cs = getComputedStyle(el);
    const tag = el.tagName.toLowerCase();
    const icon = el.matches('.icon, i[data-pix], i.fa, i.fa-solid, svg');
    const image = ['img', 'svg', 'canvas', 'video'].includes(tag);
    const field = el.matches('input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="color"]), select, textarea, button');
    const ownText = field || [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim() !== '');
    const component = el.matches(COMPONENT);
    const inline = cs.display === 'inline' && !field && !component;
    const filled = (parse(cs.backgroundColor)?.a ?? 0) > 0 || cs.backgroundImage !== 'none';
    const bordered = ['Top', 'Right', 'Bottom', 'Left'].some((s) => parseFloat(cs[`border${s}Width` as 'borderTopWidth']) > 0);
    const fields: string[] = [];
    const text = ownText || icon;
    if (text) { fields.push('color', 'fontSize'); }
    if (ownText && !icon) { fields.push('fontWeight'); }
    const fill = (filled || component) && !icon && !image;
    if (fill) { fields.push('backgroundColor'); }
    if ((bordered || component) && !icon) { fields.push('borderColor', 'borderWidth'); }
    const part = cs.display.startsWith('table') && !component;
    const radius = !inline && !icon && !part && (filled || bordered || image || component);
    if (radius) { fields.push('borderRadius'); }
    if (!inline && !icon && !image && (ownText || filled || bordered || component)) { fields.push('padding'); }
    return {fields, states: el.matches(INTERACTIVE), disable: canDisable(el) || el.matches('.btn, .page-link, .dropdown-item, .nav-link, .list-group-item-action'), text, fill, radius};
};

// ---- custom CSS: rules written by the designer for the classes of the examples
const CUSTOM_KEY = 'ds-custom-css';
let customCss = '';
try { customCss = localStorage.getItem(CUSTOM_KEY) ?? ''; } catch (error) { customCss = ''; }
/** The rules scoped to the examples (so they cannot touch the site) and with a twin for each state, like the stylesheets of the versions. */
const scopeCss = (css: string): string => {
    const sheet = new CSSStyleSheet();
    try { sheet.replaceSync(css); } catch (error) { return ''; }
    const scoped = (rules: CSSRuleList): string => [...rules].map((rule) => {
        if (rule instanceof CSSStyleRule) {
            const selectors = rule.selectorText.split(/,(?![^(]*\))/).map((s) => s.trim()).filter(Boolean);
            const twins = selectors.filter((s) => /:(hover|focus-visible|focus|active)/.test(s)).map((s) => s.replace(/:hover/g, '.ds-is-hover').replace(/:focus-visible/g, '.ds-is-focus').replace(/:focus/g, '.ds-is-focus').replace(/:active/g, '.ds-is-active'));
            return `${[...selectors, ...twins].map((s) => `.ds-frame.ds-v-scope ${s}`).join(', ')} { ${rule.style.cssText} }`;
        }
        if (rule instanceof CSSMediaRule) { return `@media ${rule.conditionText} { ${scoped(rule.cssRules)} }`; }
        return '';
    }).join('\n');
    return scoped(sheet.cssRules);
};
const applyCustomCss = (): void => {
    let style = document.getElementById('ds-custom-style') as HTMLStyleElement | null;
    if (!style) { style = document.head.appendChild(document.createElement('style')); style.id = 'ds-custom-style'; }
    style.textContent = designerOn() ? scopeCss(customCss) : '';
};
const customCssBlock = (el: Editable | null): string => `<h3>${text.customCss}<span class="ds-mini-row">${el ? `<button type="button" class="ds-mini" data-custom-insert>${text.customCssInsert}</button>` : ''}<button type="button" class="ds-mini" data-custom-reset>${text.reset}</button></span></h3>
      <p class="ds-insp-empty">${text.customCssHelp}</p>
      <textarea class="ds-custom-css" data-custom-css spellcheck="false" rows="7" aria-label="${text.customCss}" placeholder=".btn-primary {&#10;  border-radius: 2px;&#10;}">${escapeHtml(customCss)}</textarea>`;

const editPane = (el: Editable): string => {
    const caps = capabilitiesOf(el);
    const values = named(getComputedStyle(el));
    const field = ([prop, label, kind]: [string, string, EditKind]): string => {
        const value = values[prop] as string;
        let input: string;
        if (kind === 'colour') {
            const c = parse(value);
            input = `<input type="color" data-edit="${prop}" value="${c ? hex(c) : '#000000'}" aria-label="${text[label]}">`;
        } else if (kind === 'weight') {
            input = `<select data-edit="${prop}" aria-label="${text[label]}">${[300, 400, 500, 600, 700].map((w) => `<option value="${w}"${String(w) === String(parseInt(value, 10)) ? ' selected' : ''}>${w}</option>`).join('')}</select>`;
        } else {
            const now = Math.round(parseFloat(value) || 0);
            input = `<input type="range" min="0" max="${RANGES[prop] ?? 48}" step="1" data-edit="${prop}" value="${Math.min(now, RANGES[prop] ?? 48)}" aria-label="${text[label]}"><input type="number" min="0" step="1" data-edit="${prop}" value="${now}" aria-label="${text[label]}"><span class="u">px</span>`;
        }
        return `<label>${text[label]}</label><span class="ctl">${input}</span>`;
    };
    const disabled = canDisable(el) ? el.disabled : el.classList.contains('disabled');
    const chips = caps.states ? STATES.map(([cls, key]) => `<label class="ds-statechip"><input type="checkbox" data-state="${cls}"${el.classList.contains(cls) ? ' checked' : ''}>${text[key]}</label>`).join('') + (caps.disable ? `<label class="ds-statechip"><input type="checkbox" data-state="disabled"${disabled ? ' checked' : ''}>${text.stateDisabled}</label>` : '') : '';
    const shown = EDITS.filter(([prop]) => caps.fields.includes(prop));
    return `<h3>${text.states}</h3>
      ${chips ? `<div class="ds-states">${chips}</div>` : `<p class="ds-insp-empty">${text.noStates}</p>`}
      <h3>${text.editHeading}<span class="ds-mini-row"><button type="button" class="ds-mini" data-edit-undo${el._dsHistory?.length ? '' : ' disabled'}>${text.undo}</button><button type="button" class="ds-mini" data-edit-reset>${text.reset}</button></span></h3>
      ${shown.length ? `<div class="ds-edit-grid">${shown.map(field).join('')}</div>` : `<p class="ds-insp-empty">${text.noEditable}</p>`}
      <h3>${text.changes}<button type="button" class="ds-mini" data-copy-code="edit">${text.copy}</button></h3>
      <pre class="ds-source ds-insp-pre"><code id="ds-insp-edit">${editOutput(el)}</code></pre>
      ${customCssBlock(el)}`;
};
const editOutput = (el: Editable): string => {
    const set = el._dsEdits ?? {};
    const lines = Object.entries(set).map(([prop, value]) => `  ${kebab(prop)}: ${value};`);
    return lines.length ? escapeHtml(`${describe(el)} {\n${lines.join('\n')}\n}`) : `<span class="ds-insp-empty">${text.noChanges}</span>`;
};
const applyEdit = (el: Editable, prop: string, value: string, kind: EditKind | undefined): void => {
    const css = kind === 'px' ? `${value}px` : value;
    const history = el._dsHistory ?? (el._dsHistory = []);
    if (history.length === 0 || history[history.length - 1]?.[0] !== prop) { history.push([prop, el._dsEdits?.[prop] ?? null]); }
    named(el.style)[prop] = css;
    el._dsEdits = {...(el._dsEdits ?? {}), [prop]: css};
};
/** Undoes the last property that was changed, back to what it was before. */
const undoEdit = (el: Editable): void => {
    const last = el._dsHistory?.pop();
    if (!last) { return; }
    const [prop, before] = last;
    named(el.style)[prop] = before ?? '';
    const edits = {...(el._dsEdits ?? {})};
    if (before === null) { delete edits[prop]; } else { edits[prop] = before; }
    el._dsEdits = edits;
};
const resetEdits = (el: Editable): void => {
    el._dsHistory = [];
    Object.keys(el._dsEdits ?? {}).forEach((prop) => { named(el.style)[prop] = ''; });
    el._dsEdits = {};
    STATES.forEach(([cls]) => el.classList.remove(cls));
    if (canDisable(el)) { el.disabled = false; } else { el.classList.remove('disabled'); }
};

const inspect = (el: Editable, keepPath = false): void => {
    selected = el;
    if (!keepPath) {
        path = [];
        for (let node: Editable | null = el; node && !node.classList?.contains('ds-frame'); node = node.parentElement) { path.unshift(node); }
    }
    rail.dataset.rail = 'inspect';
    // Whatever fails while the panel is built must not leave a half-empty panel: say so in it.
    const build = (fn: (target: Editable) => string): string => { try { return fn(el); } catch (error) { return `<p class="ds-insp-empty">${escapeHtml(String(error))}</p>`; } };
    const tabs: [InspectorTab, string | undefined][] = [['design', text.design], ['code', text.code], ['edit', text.edit]];
    const move = (to: Direction, label: string, tip: string | undefined, ok: boolean): string => `<button type="button" data-inav="${to}" title="${tip}" aria-label="${tip}"${ok ? '' : ' disabled'}>${label}</button>`;
    const parent = Boolean(el.parentElement && inFrame(el.parentElement));
    const child = el.firstElementChild;
    body.innerHTML = `<div class="ds-insp-head"><div class="ds-insp-id"><b class="tag">${escapeHtml(el.tagName.toLowerCase())}</b><span class="cls">${escapeHtml([...el.classList].filter((c) => !c.startsWith('ds-')).map((c) => `.${c}`).join('')) || '—'}</span><button type="button" class="ds-mini ds-copysel" data-copy-selector>${text.copySelector}</button></div>
        <div class="ds-inav">${move('up', '↑', text.navParent, parent)}${move('prev', '←', text.navPrev, Boolean(el.previousElementSibling))}${move('next', '→', text.navNext, Boolean(el.nextElementSibling))}${move('down', '↓', text.navChild, Boolean(child))}</div></div>
      <div class="ds-itabs" role="tablist">${tabs.map(([id, label]) => `<button type="button" role="tab" data-itab="${id}" aria-selected="${state.itab === id}">${label}</button>`).join('')}</div>
      <div data-ipane="design"${state.itab === 'design' ? '' : ' hidden'}>${build(designPane)}</div>
      <div data-ipane="code"${state.itab === 'code' ? '' : ' hidden'}>${build(codePane)}</div>
      <div data-ipane="edit"${state.itab === 'edit' ? '' : ' hidden'}>${build(editPane)}</div>`;
    drawSelection();
};

/** Move the selection to the parent, a sibling or the first child. */
const go = (to: Direction): void => {
    if (!selected) { return; }
    const next = {up: selected.parentElement, prev: selected.previousElementSibling, next: selected.nextElementSibling, down: selected.firstElementChild}[to] as Editable | null;
    if (next && inFrame(next)) { inspect(next); }
};

// ---------------------------------------------------------------- wiring
const closeMenus = (except?: Element | null): void => { $$<HTMLDetailsElement>('details.ds-dd[open]').forEach((d) => { if (d !== except) { d.open = false; } }); };
const copy = async(value: string, el: Element): Promise<boolean> => {
    try { await navigator.clipboard.writeText(value); el.classList.add('is-copied'); setTimeout(() => el.classList.remove('is-copied'), 900); return true; } catch (error) { return false; }
};

document.addEventListener('mousemove', (event) => {
    const el = designerOn() && event.target instanceof Element ? event.target.closest('.ds-frame *') : null;
    if (!hoverBox) { hoverBox = document.body.appendChild(document.createElement('div')); hoverBox.className = 'ds-hover-box'; }
    if (!el) { hoverBox.hidden = true; return; }
    const r = el.getBoundingClientRect();
    Object.assign(hoverBox.style, {left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`});
    hoverBox.hidden = false;
});

const MODES = ['light', 'dark', 'system'];
document.addEventListener('toggle', (event) => {
    const group = event.target;
    if (!(group instanceof HTMLDetailsElement) || !group.matches('details[data-pgroup]')) { return; }
    const closed = new Set(closedGroups());
    if (group.open) { closed.delete(group.dataset.pgroup ?? ''); } else { closed.add(group.dataset.pgroup ?? ''); }
    store('ds-insp-closed', JSON.stringify([...closed]));
}, true);
document.addEventListener('keydown', (event) => {
    if (!designerOn() || !selected) { return; }
    const field = event.target instanceof Element ? event.target.closest('input, textarea, select') : null;
    if (field) { return; }
    if (event.key === 'Escape') { clearSelection(); drawSelection(); return; }
    const keys: Record<string, Direction> = {ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'prev', ArrowRight: 'next'};
    const to = keys[event.key];
    if (event.altKey && to) { event.preventDefault(); go(to); }
});
let customTimer = 0;
document.addEventListener('input', (event) => {
    const area = event.target;
    if (!(area instanceof HTMLTextAreaElement) || !area.matches('[data-custom-css]')) { return; }
    customCss = area.value;
    store(CUSTOM_KEY, customCss || null);
    window.clearTimeout(customTimer);
    customTimer = window.setTimeout(() => { applyCustomCss(); if (selected) { drawSelection(); } }, 200);
});
const EDIT_KIND: Record<string, EditKind> = Object.fromEntries(EDITS.map(([prop, , kind]) => [prop, kind]));
const COPIES: Record<string, string> = {html: '#ds-insp-html', css: '#ds-insp-css', edit: '#ds-insp-edit'};

document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) { return; }
    closeMenus(target.closest('details.ds-dd'));

    // An element of an example is selected; everything else on a click is about the page.
    const frame = target.closest('.ds-frame');
    if (frame && target !== frame) {
        if (designerOn()) { event.preventDefault(); inspect(target as Editable); } else if (target.closest('a[href]')) { event.preventDefault(); }
        return;
    }
    if (target.closest('[data-custom-reset]')) {
        customCss = '';
        store(CUSTOM_KEY, null);
        $$<HTMLTextAreaElement>('[data-custom-css]').forEach((a) => { a.value = ''; });
        applyCustomCss();
        return;
    }
    if (target.closest('[data-custom-insert]') && selected) {
        const classes = [...selected.classList].filter((c) => !c.startsWith('ds-'));
        const selector = classes.length ? classes.map((c) => `.${c}`).join('') : selected.tagName.toLowerCase();
        const area = $<HTMLTextAreaElement>('[data-custom-css]');
        if (area) {
            const gap = area.value && !area.value.endsWith('\n') ? '\n' : '';
            area.value = `${area.value}${gap}${selector} {\n  \n}\n`;
            area.dispatchEvent(new Event('input', {bubbles: true}));
            area.focus();
            area.setSelectionRange(area.value.length - 3, area.value.length - 3);
        }
        return;
    }
    if (target.closest('[data-designer-toggle]')) {
        state.designer = !state.designer;
        store('ds-designer', state.designer ? '1' : '0');
        applyDesigner();
        return;
    }

    const itab = target.closest<HTMLElement>('[data-itab]');
    if (itab) {
        state.itab = itab.dataset.itab as InspectorTab;
        $$('[data-itab]', body).forEach((b) => b.setAttribute('aria-selected', String(b === itab)));
        $$('[data-ipane]', body).forEach((p) => { p.hidden = p.dataset.ipane !== state.itab; });
        return;
    }
    const move = target.closest<HTMLElement>('[data-inav]');
    if (move) { go(move.dataset.inav as Direction); return; }
    const step = target.closest<HTMLElement>('[data-ipath]');
    if (step) { const node = path[Number(step.dataset.ipath)]; if (node) { inspect(node, true); } return; }
    if (target.closest('[data-edit-reset]') && selected) { resetEdits(selected); inspect(selected, true); return; }
    if (target.closest('[data-edit-undo]') && selected) { undoEdit(selected); inspect(selected, true); return; }
    const selectorButton = target.closest<HTMLElement>('[data-copy-selector]');
    if (selectorButton && selected) { copy(path.map(describe).join(' > '), selectorButton); return; }
    const code = target.closest<HTMLElement>('[data-copy-code]');
    if (code) { copy($(COPIES[code.dataset.copyCode ?? ''] ?? '')?.innerText ?? '', code); return; }

    const tab = target.closest<HTMLElement>('[data-tab]');
    if (tab) {
        const block = tab.closest('.ds-example') ?? document;
        $$('[data-tab]', block).forEach((b) => b.setAttribute('aria-selected', String(b === tab)));
        $$('[data-pane]', block).forEach((p) => { p.hidden = p.dataset.pane !== tab.dataset.tab; });
        return;
    }
    const icon = target.closest<HTMLElement>('[data-copy-id]');
    if (icon) { copy(icon.dataset.copyId ?? '', icon); return; }
    const copyBtn = target.closest<HTMLElement>('.ds-copy');
    if (copyBtn && !copyBtn.dataset.labCopy) {
        const node = copyBtn.parentElement?.querySelector('code');
        const label = copyBtn.textContent;
        copy(node?.textContent ?? '', copyBtn).then((ok) => { if (ok) { copyBtn.textContent = text.copied ?? ''; setTimeout(() => { copyBtn.textContent = label; }, 1200); } });
        return;
    }

    const systemPick = target.closest<HTMLElement>('#ds-sysver [data-system-version]');
    if (systemPick) {
        state.systemVersion = systemPick.dataset.systemVersion ?? state.systemVersion;
        store('ds-system-version', state.systemVersion);
        root.dataset.systemVersion = state.systemVersion;
        const label = $('#ds-sysver-label');
        if (label) { label.textContent = `v${state.systemVersion}`; }
        $$<HTMLElement>('#ds-sysver [data-system-version]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.systemVersion === state.systemVersion)));
        return;
    }
    const themePick = target.closest<HTMLElement>('#ds-themever [data-theme-version]');
    if (themePick) {
        state.themeVersion = themePick.dataset.themeVersion ?? state.themeVersion;
        store('ds-theme-version', state.themeVersion);
        applyBrand();
        return;
    }
    const pick = target.closest<HTMLElement>('#ds-version [data-version], [data-pick-version]');
    if (pick) {
        state.version = pick.dataset.version ?? pick.dataset.pickVersion ?? state.version;
        store('ds-version', state.version);
        apply();
        return;
    }
    // The buttons of the colour mode carry data-set-mode: the side panel has a data-rail of its own, so nothing else can be taken for one.
    const mode = target.closest<HTMLElement>('[data-set-mode]');
    if (mode && MODES.includes(mode.dataset.setMode ?? '')) {
        state.mode = mode.dataset.setMode === 'system' ? null : mode.dataset.setMode as Mode;
        store('ds-mode', state.mode);
        apply();
        return;
    }
    if (target.closest('[data-brand-toggle]')) {
        state.brand = !state.brand;
        store('ds-brand', state.brand ? '1' : '0');
        apply();
        return;
    }
    if (!target.closest('#ds-rail') && !frame) { clearSelection(); }
});

// Edit the selected element and force its states.
document.addEventListener('input', (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement || input instanceof HTMLSelectElement) || !selected || !input.matches('[data-edit]')) { return; }
    const prop = input.dataset.edit ?? '';
    applyEdit(selected, prop, input.value, EDIT_KIND[prop]);
    $$<HTMLInputElement>(`[data-edit="${prop}"]`).forEach((other) => { if (other !== input) { other.value = input.value; } });
    const output = $('#ds-insp-edit');
    if (output) { output.innerHTML = editOutput(selected); }
    drawSelection();
});
document.addEventListener('change', (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !selected || !input.matches('[data-state]')) { return; }
    const flag = input.dataset.state ?? '';
    if (flag === 'disabled') {
        if (canDisable(selected)) { selected.disabled = input.checked; } else { selected.classList.toggle('disabled', input.checked); }
    } else {
        selected.classList.toggle(flag, input.checked);
    }
    drawSelection();
});

document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { clearSelection(); closeMenus(); return; }
    // With something selected the arrows walk the tree: up to the parent, down to the first child, sideways between siblings.
    const keys: Record<string, Direction> = {ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'prev', ArrowRight: 'next'};
    const typing = event.target instanceof Element && event.target.closest('input, select, textarea, [contenteditable]');
    const direction = keys[event.key];
    if (selected && direction && !typing && !event.altKey && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        go(direction);
    }
});
document.addEventListener('submit', (event) => {
    if (event.target instanceof Element && event.target.closest('.ds-frame')) { event.preventDefault(); }
}, true);
// Capture: the canvas of an example scrolls on its own, and that does not bubble to the window.
window.addEventListener('scroll', () => { drawSelection(); if (hoverBox) { hoverBox.hidden = true; } }, {passive: true, capture: true});
window.addEventListener('resize', () => { drawSelection(); renderMeasures(); });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (!state.mode) { apply(); } });
$('#ds-icon-filter')?.addEventListener('input', renderIcons);

const menu = $('#ds-menu');
const nav = $('#ds-nav');
menu?.addEventListener('click', () => {
    if (!nav) { return; }
    const open = !nav.classList.contains('is-open');
    nav.classList.toggle('is-open', open);
    menu.setAttribute('aria-expanded', String(open));
});
nav?.addEventListener('click', (event) => { if (event.target instanceof Element && event.target.closest('a')) { nav.classList.remove('is-open'); menu?.setAttribute('aria-expanded', 'false'); } });

const head = $('.ds-head');
const toolsBtn = $('#ds-tools-btn');
const setTools = (open: boolean): void => {
    head?.classList.toggle('is-tools-open', open);
    toolsBtn?.setAttribute('aria-expanded', String(open));
    if (open && nav) { nav.classList.remove('is-open'); menu?.setAttribute('aria-expanded', 'false'); }
};
toolsBtn?.addEventListener('click', () => setTools(!head?.classList.contains('is-tools-open')));
menu?.addEventListener('click', () => { if (nav?.classList.contains('is-open')) { setTools(false); } });
document.addEventListener('click', (event) => { if (event.target instanceof Element && head?.classList.contains('is-tools-open') && !event.target.closest('.ds-head')) { setTools(false); } });
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') { setTools(false); } });
// On narrow screens the versions move into the panel with the other tools.
const versions = $('#ds-versions');
const brandLeft = $('.ds-head-left');
const tools = $('#ds-tools');
const small = matchMedia('(max-width: 980px)');
const placeVersions = (): void => {
    if (!versions || !tools || !brandLeft) { return; }
    if (small.matches) { tools.prepend(versions); } else { brandLeft.after(versions); }
};
placeVersions();
small.addEventListener('change', () => { placeVersions(); setTools(false); });

// Code in a page: wrap each block in a card with its language and a button that copies it.
const LANGS: Record<string, string> = {js: 'JavaScript', javascript: 'JavaScript', ts: 'TypeScript', json: 'JSON', html: 'HTML', css: 'CSS', scss: 'SCSS', php: 'PHP', bash: 'Shell', sh: 'Shell', http: 'HTTP', mustache: 'Mustache', plaintext: 'Text', text: 'Text'};
$$<HTMLElement>('.ds-article pre.astro-code').forEach((pre) => {
    const language = pre.dataset.language ?? 'text';
    const card = document.createElement('div');
    card.className = 'ds-code';
    const bar = document.createElement('div');
    bar.className = 'ds-code-bar';
    const label = document.createElement('span');
    label.className = 'ds-code-lang';
    label.textContent = LANGS[language] ?? language;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ds-code-copy';
    button.textContent = text.copy as string;
    button.addEventListener('click', () => {
        copy(pre.textContent ?? '', button).then((ok) => { if (ok) { button.textContent = text.copied as string; setTimeout(() => { button.textContent = text.copy as string; }, 1200); } });
    });
    bar.append(label, button);
    pre.replaceWith(card);
    card.append(bar, pre);
});

// The navigation remembers what is open and where it is scrolled, so a click (or a reload) does not send the reader back to the top.
const navIn = $<HTMLElement>('.ds-nav-in');
const saveNav = (): void => {
    if (!navIn) { return; }
    const open: Record<string, boolean> = {};
    $$<HTMLDetailsElement>('details[data-nav-key]', navIn).forEach((d) => { open[d.dataset.navKey as string] = d.open; });
    store('ds-nav', JSON.stringify({open, top: navIn.scrollTop}));
};
if (navIn) {
    navIn.addEventListener('toggle', saveNav, true);
    let pending = 0;
    navIn.addEventListener('scroll', () => { window.clearTimeout(pending); pending = window.setTimeout(saveNav, 150); }, {passive: true});
    window.addEventListener('pagehide', saveNav);
    // Without a saved position, the page you are on is brought into view.
    const here = navIn.querySelector<HTMLElement>('[aria-current="page"]');
    let known = false;
    try { known = Boolean(localStorage.getItem('ds-nav')); } catch (error) { known = false; }
    if (here && !known) { here.scrollIntoView({block: 'center'}); }
}
// The footer goes over the side columns; they shrink by what it covers so their last items stay reachable.
const footer = $('.ds-footer');
const shell = $('.ds-shell');
if (footer && shell) {
    let frame = 0;
    const fit = (): void => {
        frame = 0;
        shell.style.setProperty('--ds-foot-overlap', `${Math.max(0, Math.ceil(innerHeight - footer.getBoundingClientRect().top))}px`);
    };
    const queue = (): void => { if (!frame) { frame = requestAnimationFrame(fit); } };
    addEventListener('scroll', queue, {passive: true});
    addEventListener('resize', queue);
    fit();
}

const headings = $$('.ds-article h2[id], .ds-article h3[id]');
if (headings.length) {
    const spy = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
            if (entry.isIntersecting) { $$('.ds-toc a').forEach((a) => a.setAttribute('aria-current', String(a.getAttribute('href') === `#${entry.target.id}`))); }
        });
    }, {rootMargin: '-15% 0px -75% 0px'});
    headings.forEach((h) => spy.observe(h));
}

installBehaviours({bs5, enabled: () => !designerOn()});
installSelectMenus({enabled: () => !designerOn()});
installRipple({enabled: () => !designerOn()});
installMultiSelects({enabled: () => !designerOn()});
installTips({enabled: () => !designerOn()});
phone.addEventListener('change', applyDesigner);
applyDesigner();
applyDesigner();
apply();
