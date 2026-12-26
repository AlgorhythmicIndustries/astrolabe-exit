/** The printed backup of an exit key: 12 words, the key's address, and how to use them. */
function esc(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

const STYLE = `
  @page { size: A4; margin: 18mm; }
  body { font-family: "Atkinson Hyperlegible", Verdana, "DejaVu Sans", sans-serif; color: #000; font-size: 12pt; line-height: 1.45; }
  h1 { font-size: 22pt; margin: 0 0 4pt; }
  .date { color: #444; margin: 0 0 16pt; }
  ol { list-style: none; padding: 0; margin: 14pt 0 18pt; display: grid; grid-template-columns: repeat(3, 1fr); gap: 10pt 14pt; }
  li { display: flex; align-items: baseline; gap: 8pt; border: 1.5pt solid #000; border-radius: 6pt; padding: 8pt 10pt; }
  .n { font-size: 10pt; color: #444; min-width: 16pt; }
  .w { font-size: 17pt; font-weight: 700; font-family: "DejaVu Sans Mono", Consolas, monospace; }
  .box { border-left: 4pt solid #000; padding: 4pt 0 4pt 12pt; margin: 14pt 0; }
  .addr { font-family: "DejaVu Sans Mono", Consolas, monospace; font-size: 11pt; word-spacing: 4pt; }
  h2 { font-size: 13pt; margin: 18pt 0 4pt; }
  p { margin: 0 0 6pt; }
  .kind { display: inline-block; border: 2pt solid #000; border-radius: 4pt; padding: 2pt 8pt; font-weight: 700; margin-bottom: 8pt; }
`;

type Sheet = { words: string[]; address: string; createdAt: Date };

function sheetParts(params: Sheet) {
  return {
    words: params.words
      .map((word, i) => `<li><span class="n">${i + 1}</span><span class="w">${esc(word)}</span></li>`)
      .join(''),
    address: esc(params.address).match(/.{1,4}/g)!.join(' '),
    date: params.createdAt.toLocaleDateString(undefined, { dateStyle: 'long' }),
  };
}

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>${STYLE}</style></head><body>
${body}
</body></html>`;
}

export function backupSheetHtml(params: Sheet): string {
  const { words, address, date } = sheetParts(params);
  return page('Astrolabe exit key backup', `<p class="kind">Exit key</p>
<h1>Astrolabe exit key backup</h1>
<p class="date">Made on ${esc(date)}</p>
<p>These 12 words are a backup of your exit key. With them you can move your money out of Astrolabe to your own safe wallet, even if the Astrolabe website and app are down.</p>
<ol>${words}</ol>
<div class="box">
  <p><strong>Keep this paper somewhere safe and private.</strong> Anyone with these words can freeze your account or send your money to your safe wallet. They cannot send it anywhere else.</p>
  <p>Never type these words into a website or a wallet app. Only the Astrolabe Emergency Exit app uses them.</p>
</div>
<h2>How to use it</h2>
<p>Open the Astrolabe Emergency Exit app on a computer. Choose <strong>Type my 12 backup words</strong> and type the words in the order shown.</p>
<h2>Exit key address</h2>
<p class="addr">${address}</p>
<p>This is not a secret. It lets you check that the words open the right key.</p>`);
}

/** The only copy of a paper safe wallet: its 12 words and its address. */
export function safeWalletSheetHtml(params: Sheet): string {
  const { words, address, date } = sheetParts(params);
  return page('Astrolabe safe wallet', `<p class="kind">Safe wallet</p>
<h1>Your safe wallet</h1>
<p class="date">Made on ${esc(date)}</p>
<p>If you ever use the emergency exit, your money goes to this wallet. These 12 words are the only way to open it. Nobody, including Astrolabe, has another copy.</p>
<ol>${words}</ol>
<div class="box">
  <p><strong>Anyone with these words can take the money in this wallet.</strong> Keep this paper somewhere safe and private.</p>
  <p><strong>Keep it apart from your exit key.</strong> Store it in a different place from your exit key file and your exit key words.</p>
</div>
<h2>How to use it after an emergency exit</h2>
<p>Install a Solana wallet app, such as Phantom or Solflare, on your phone or computer. Choose to import an existing wallet with a recovery phrase, and type these 12 words in order. Check that the app shows the address below. Your money will be there.</p>
<h2>Safe wallet address</h2>
<p class="addr">${address}</p>
<p>This is not a secret. It is the address you give Astrolabe as your safe wallet.</p>`);
}
