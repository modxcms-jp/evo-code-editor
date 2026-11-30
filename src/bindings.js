import { pickedCompletion } from '@codemirror/autocomplete';
import { lister, entryOptions, SEGMENT } from './paths.js';

// バインディング（@FILE など）の補完。Evolution がバインディングとして読むのは欄の先頭だけなので、
// 1 行目の頭でだけ出す。テンプレート・チャンク・本文で効くのは @FILE・@INCLUDE・@URL（atBind()）

const DETAIL = {
    ja: { FILE: 'ファイルの中身', INCLUDE: 'PHP のファイルを実行した出力', URL: 'URL の中身' },
    en: { FILE: 'file contents', INCLUDE: 'output of a PHP file', URL: 'contents of a URL' }
};
// 値にファイルの名前を出すもの → サーバーに渡す種類（@FILE は PHP 以外、@INCLUDE は PHP だけ）
const FILE_MODE = { FILE: 'file', INCLUDE: 'include' };

const NAME_BEFORE = /^@[A-Za-z]*$/;
// 名前と値の区切りは 1 文字（: か空白）。値の前後の空白は Evolution が取り除く
const VALUE_BEFORE = /^@(FILE|INCLUDE)[: ][ \t]*(.*)$/;

// 名前を入れる。名前の途中で選んだときは、後ろに続く名前の残りも置き換える（区切りと値はそのまま）
function applyName(view, completion, from, to) {
    const end = to + /^[A-Za-z]*/.exec(view.state.doc.sliceString(to, view.state.doc.lineAt(to).to))[0].length;
    view.dispatch({
        changes: { from, to: end, insert: completion.label },
        selection: { anchor: from + completion.label.length },
        annotations: pickedCompletion.of(completion),
        userEvent: 'input.complete'
    });
}

/** 欄の先頭のバインディング（名前か、@FILE・@INCLUDE の値）を打っているところか */
export function inBinding(state, pos) {
    const line = state.doc.lineAt(pos);
    if (line.number !== 1) return false;
    const before = line.text.slice(0, pos - line.from);
    return NAME_BEFORE.test(before) || VALUE_BEFORE.test(before);
}

function nameSource(lang) {
    const detail = DETAIL[lang] || DETAIL.en;
    const options = Object.keys(detail).map((name) => ({ label: '@' + name, detail: detail[name], type: 'keyword', apply: applyName }));
    return (context) => {
        const m = context.matchBefore(NAME_BEFORE);
        if (!m || m.from !== 0) return null;
        return { from: 0, options, validFor: NAME_BEFORE };
    };
}

function valueSource(url) {
    const list = lister(url);
    return async (context) => {
        const line = context.state.doc.lineAt(context.pos);
        if (line.number !== 1) return null;
        const m = VALUE_BEFORE.exec(line.text.slice(0, context.pos - line.from));
        if (!m) return null;
        const path = m[2];
        const slash = path.lastIndexOf('/');
        // サイトの直下からの場所として探す（先頭の / も同じ）
        const dir = slash < 0 ? '' : path.slice(0, slash + 1).replace(/^\/+/, '');
        const partial = path.slice(slash + 1);
        if (/\s/.test(partial)) return null;
        const data = await list(FILE_MODE[m[1]], dir);
        if (context.aborted) return null;
        const options = entryOptions(data);
        if (!options.length) return null;
        return { from: context.pos - partial.length, options, validFor: SEGMENT };
    };
}

/**
 * @param {object} o { lang, filesUrl: ディレクトリの中の名前を返す口（無ければ値は補完しない） }
 * @returns {Array} 補完の元
 */
export function bindingSources(o) {
    return [nameSource(o.lang), o.filesUrl ? valueSource(o.filesUrl) : null].filter(Boolean);
}
