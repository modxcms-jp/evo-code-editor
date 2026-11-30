import { EditorState, Prec } from '@codemirror/state';
import { keymap } from '@codemirror/view';
import { autocompletion, pickedCompletion, acceptCompletion } from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import { codeSources, wordSource } from './phpCompletion.js';
import { bindingSources, inBinding } from './bindings.js';
import { attrPathSource, attrPathBefore } from './paths.js';

// 補完。一覧を打つたびに出すのは、HTML・CSS などの書き手が候補から選ぶことの多いものだけ。
// JS・PHP などは、改行の Enter が候補に取られないよう、Ctrl+Space で出したときだけにする

// 文書の項目（site_content の列）。テンプレート変数の名前は、サーバーから受け取る
const FIELDS = [
    'id', 'pagetitle', 'longtitle', 'description', 'alias', 'link_attributes', 'introtext', 'content', 'menutitle',
    'parent', 'template', 'menuindex', 'published', 'pub_date', 'unpub_date', 'publishedon', 'publishedby',
    'isfolder', 'richtext', 'searchable', 'cacheable', 'hidemenu', 'alias_visible', 'donthit', 'type', 'contentType',
    'content_dispo', 'privateweb', 'privatemgr', 'createdby', 'createdon', 'editedby', 'editedon',
    'deleted', 'deletedon', 'deletedby'
];

// 開きの記号 → 閉じの記号と、出す候補の種類
const TAGS = {
    '{{': { close: '}}', lists: ['chunks'] },
    '[[': { close: ']]', lists: ['snippets'] },
    '[!': { close: '!]', lists: ['snippets'] },
    '[*': { close: '*]', lists: ['fields', 'tvs'] },
    '[(': { close: ')]', lists: ['settings'] }
};
// 名前に使える文字（日本語の名前も通す）。[*#pagetitle*] の # は名前に含めない
const NAME = '[^\\s{}\\[\\]()*!?&:=`"\'<>]*';
const BEFORE = new RegExp(`(\\{\\{|\\[\\[|\\[!|\\[\\*#?|\\[\\()(${NAME})$`);
const VALID = new RegExp(`^${NAME}$`);
const TAIL = new RegExp(`^${NAME}`);

function options(names, close) {
    const make = (type) => ([label, detail]) => ({ label, detail: detail || undefined, type, apply: applyWith(close) });
    const lists = {
        chunks: (names.chunks || []).map(make('constant')),
        snippets: (names.snippets || []).map(make('function')),
        fields: FIELDS.map((f) => [f]).map(make('property')),
        tvs: (names.tvs || []).map(make('variable')),
        settings: (names.settings || []).map(make('keyword'))
    };
    return (keys) => keys.flatMap((k) => lists[k]);
}

// 名前と閉じの記号を入れる。後ろに続く名前の残りも置き換える。
// その後ろが閉じの記号・引数（?・&）・モディファイア（:）なら、すでにあるタグの名前の打ち直しなので、名前だけ入れる
function applyWith(close) {
    return (view, completion, from, to) => {
        const line = view.state.doc.lineAt(to);
        const rest = line.text.slice(to - line.from);
        const end = to + TAIL.exec(rest)[0].length;
        const next = rest.slice(end - to);
        const insert = completion.label + (next.startsWith(close) || /^\s*[?&:]/.test(next) ? '' : close);
        view.dispatch({
            changes: { from, to: end, insert },
            selection: { anchor: from + insert.length },
            annotations: pickedCompletion.of(completion),
            userEvent: 'input.complete'
        });
    };
}

// Evolution のタグの名前を打っているところか
function inTagName(state, pos) {
    const line = state.doc.lineAt(pos);
    return BEFORE.test(line.text.slice(0, pos - line.from));
}

/** Evolution のタグの名前か、欄の先頭のバインディングを打っているところか（HTML の補完に、タグを並べさせない） */
export function inOwnName(state, pos) {
    return inTagName(state, pos) || inBinding(state, pos);
}

// HTML のタグの名前・属性の名前のところか（HTML の補完がタグ・属性の名前を出す）
const MARKUP = /^(TagName|StartTag|StartCloseTag|IncompleteTag|IncompleteCloseTag|OpenTag|SelfClosingTag|CloseTag|AttributeName)$/;
function inMarkup(state, pos) {
    return MARKUP.test(syntaxTree(state).resolveInner(pos, -1).name);
}

function tagSource(names) {
    const cache = {};
    const listFor = (open) => {
        const tag = TAGS[open];
        if (!cache[open]) cache[open] = options(names, tag.close)(tag.lists);
        return cache[open];
    };
    return (context) => {
        const m = context.matchBefore(BEFORE);
        if (!m) return null;
        const [, open, name] = /^(\{\{|\[\[|\[!|\[\*#?|\[\()(.*)$/s.exec(m.text);
        const list = listFor(open.replace('#', ''));
        if (!list.length) return null;
        return { from: m.to - name.length, options: list, validFor: VALID };
    };
}

/**
 * @param {object} o {
 *   typing: 打つたびに一覧を出すか, tags: Evolution のタグを補完するか, names: サーバーから受け取った名前,
 *   php: Evolution の API（$modx-> など）を補完するか, words: 文書の中の単語を Ctrl+Space で出すか
 *   bindings: バインディングを補完するなら { lang, filesUrl },
 *   files: src・href などの値でファイルの場所を補完するなら、ディレクトリの中の名前を返す口
 * }
 */
export function completion(o) {
    const files = o.files;
    // 単語を出さないところ（専用の補完が受け持つところ）
    const owned = [
        inMarkup,
        ...(o.tags ? [inTagName] : []),
        ...(o.bindings ? [inBinding] : []),
        ...(files ? [(state, pos) => attrPathBefore(state, pos) !== null] : [])
    ];
    // 補完の元は 1 つだけ作る（CodeMirror は関数そのもので元を見分けるので、読むたびに作ると結果が捨てられる）
    const sources = [
        ...(o.tags ? [tagSource(o.names || {})] : []),
        ...(o.bindings ? bindingSources(o.bindings) : []),
        ...(files ? [attrPathSource(files)] : []),
        ...codeSources(o),
        ...(o.words ? [wordSource(owned)] : [])
    ];
    const data = sources.length ? sources.map((autocomplete) => ({ autocomplete })) : null;
    return [
        // 一覧は Enter のほか Tab でも決める。一覧が開いていなければ何もせず、字下げや Emmet の展開に回す。
        // 一覧が開いているときは、Emmet の展開や PHP の字下げ（setup.js・emmet.js）より先に決める
        Prec.highest(keymap.of([{ key: 'Tab', run: acceptCompletion }])),
        autocompletion({ activateOnTyping: o.typing, activateOnCompletion: (c) => c.reopen === true, maxRenderedOptions: 200 }),
        data ? EditorState.languageData.of(() => data) : []
    ];
}
