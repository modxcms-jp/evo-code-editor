import { pickedCompletion } from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';

// サイトのファイルの場所の補完。名前の一覧はサーバー（plugin.php の OnManagerPageInit）から、ディレクトリごとに受け取る。
// バインディング（@FILE など）の値と、HTML の src・href などの値で使う

// 打ちかけの名前（次の / まで）。引用符・<>・?#（クエリ・アンカー）は名前に含めない
// （含めると、選んだときに後ろの "></p> まで置き換え、</p> の / をすでにある区切りと取り違える）
export const SEGMENT = /^[^/\s"'<>?#]*/;
// サイトのファイルを指す属性
const PATH_ATTRS = new Set(['src', 'href', 'poster', 'background', 'data', 'action']);

// 一覧の問い合わせは、同じ口・同じ場所なら 1 回にする（バインディングと属性の値で分けない）
const caches = new Map();
export function lister(url) {
    if (!caches.has(url)) caches.set(url, new Map());
    const cache = caches.get(url);
    return (mode, dir) => {
        const key = mode + '\n' + dir;
        if (!cache.has(key)) {
            const promise = fetch(`${url}&mode=${mode}&path=${encodeURIComponent(dir)}`, {
                credentials: 'same-origin',
                headers: { Accept: 'application/json' }
            })
                .then((r) => (r.ok ? r.json() : null))
                // ログインが切れたときなどは HTML が返る。何も出さず、次に打ったときに問い合わせ直す
                .catch(() => null)
                .then((data) => {
                    if (!data || !Array.isArray(data.dirs) || !Array.isArray(data.files)) {
                        cache.delete(key);
                        return { dirs: [], files: [] };
                    }
                    return data;
                });
            cache.set(key, promise);
        }
        return cache.get(key);
    };
}

// 選んだ名前で、打ちかけのところ（次の / まで）を置き換える。ディレクトリなら、続けてその中の名前を出す
// （reopen。startCompletion で開くと明示の呼び出しになり、HTML の補完が本文の中でタグを全部出して、名前が埋もれる）
function applyEntry(isDir) {
    return (view, completion, from, to) => {
        const line = view.state.doc.lineAt(to);
        const rest = line.text.slice(to - line.from);
        const end = to + SEGMENT.exec(rest)[0].length;
        const name = completion.label.replace(/\/$/, '');
        const hasSlash = isDir && view.state.doc.sliceString(end, end + 1) === '/';
        const insert = name + (isDir && !hasSlash ? '/' : '');
        view.dispatch({
            changes: { from, to: end, insert },
            selection: { anchor: from + insert.length + (hasSlash ? 1 : 0) },
            annotations: pickedCompletion.of(completion),
            userEvent: 'input.complete'
        });
    };
}

const applyDir = applyEntry(true);
const applyFile = applyEntry(false);

// ファイルは type を file にする（text は文書の中の単語と同じ abc の印になり、見分けられない）
export function entryOptions(data) {
    return [
        ...data.dirs.map((name) => ({ label: name + '/', type: 'namespace', boost: 1, reopen: true, apply: applyDir })),
        ...data.files.map((name) => ({ label: name, type: 'file', apply: applyFile }))
    ];
}

/**
 * HTML の属性の値で、サイトのファイルを指すもの（src・href など）の、カーソルまでの値。当てはまらなければ null
 * @returns {{ from: number, value: string } | null}
 */
export function attrPathBefore(state, pos) {
    const node = syntaxTree(state).resolveInner(pos, -1);
    if (node.name !== 'AttributeValue' && node.name !== 'UnquotedAttributeValue') return null;
    const nameNode = node.parent && node.parent.getChild('AttributeName');
    if (!nameNode || !PATH_ATTRS.has(state.sliceDoc(nameNode.from, nameNode.to).toLowerCase())) return null;
    let from = node.from;
    const first = state.sliceDoc(from, from + 1);
    if (node.name === 'AttributeValue' && (first === '"' || first === "'")) from++;
    if (pos < from) return null;
    const value = state.sliceDoc(from, pos);
    // 閉じの引用符の無いまま次の行に続いたもの
    if (/[\n"']/.test(value)) return null;
    return { from, value };
}

// サイトの中を指す場所か。URL（https: など）・// で始まるもの・# だけのもの・タグ（[~1~]・[(site_url)]・{{…}}）を含むものは外す
function sitePath(value) {
    return !/^(#|\/\/|[a-z][a-z0-9+.-]*:)/i.test(value) && !/[[\]{}?#\s]/.test(value);
}

export function attrPathSource(url) {
    const list = lister(url);
    return async (context) => {
        const m = attrPathBefore(context.state, context.pos);
        if (!m || !sitePath(m.value)) return null;
        const slash = m.value.lastIndexOf('/');
        // サイトの直下からの場所として探す（先頭の / と ./ も同じ）
        const dir = slash < 0 ? '' : m.value.slice(0, slash + 1).replace(/^(\.\/|\/)+/, '');
        if (/(^|\/)\.\.?\//.test(dir)) return null;
        const partial = m.value.slice(slash + 1);
        const data = await list('file', dir);
        if (context.aborted) return null;
        const options = entryOptions(data);
        if (!options.length) return null;
        return { from: context.pos - partial.length, options, validFor: SEGMENT };
    };
}
