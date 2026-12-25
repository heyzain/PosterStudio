const inlinePattern = /(`[^`\n]+`|\*\*[^*\n]+\*\*|(?<!\w)__[^_\n]+__(?!\w)|(?<!\w)_[^_\n]+_(?!\w)|\*[^*\n]+\*|\[[^\]\n]+\]\([^)\n]+\))/g;

function inline(text) {
  const nodes = [];
  let last = 0;
  let match;
  let key = 0;
  inlinePattern.lastIndex = 0;
  while ((match = inlinePattern.exec(text))) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const token = match[0];
    if (token.startsWith('`')) nodes.push(<code key={key++}>{token.slice(1, -1)}</code>);
    else if (token.startsWith('**') || token.startsWith('__')) nodes.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    else if (token.startsWith('[')) {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      nodes.push(<span key={key++} className="md-link" title={link[2]}>{link[1]}</span>);
    } else nodes.push(<em key={key++}>{token.slice(1, -1)}</em>);
    last = match.index + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

const listItem = /^\s*[-*+]\s+/;
const orderedItem = /^\s*\d+[.)]\s+/;
const fenceLine = /^\s*```\w*\s*$/;
const headingLine = /^\s{0,3}(#{1,4})\s+(.*?)\s*#*\s*$/;
const quoteLine = /^\s{0,3}>\s?/;
const ruleLine = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const paragraphStop = /^\s*(```|#{1,4}\s+|>|[-*+]\s+|\d+[.)]\s+)/;

function blocks(source) {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let index = 0;
  let key = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) { index++; continue; }
    if (fenceLine.test(line)) {
      const code = [];
      index++;
      while (index < lines.length && !fenceLine.test(lines[index])) code.push(lines[index++]);
      if (index < lines.length) index++;
      out.push(<pre key={key++} className="md-code"><code>{code.join('\n')}</code></pre>);
      continue;
    }
    const heading = headingLine.exec(line);
    if (heading) {
      const Tag = 'h' + Math.min(heading[1].length + 1, 5);
      out.push(<Tag key={key++} className="md-heading">{inline(heading[2])}</Tag>);
      index++;
      continue;
    }
    if (ruleLine.test(line)) { out.push(<hr key={key++} />); index++; continue; }
    if (quoteLine.test(line)) {
      const quote = [];
      while (index < lines.length && quoteLine.test(lines[index])) quote.push(lines[index++].replace(quoteLine, ''));
      out.push(<blockquote key={key++}>{blocks(quote.join('\n'))}</blockquote>);
      continue;
    }
    if (listItem.test(line)) {
      const items = [];
      while (index < lines.length && listItem.test(lines[index])) items.push(lines[index++].replace(listItem, ''));
      out.push(<ul key={key++}>{items.map((entry, item) => <li key={item}>{inline(entry)}</li>)}</ul>);
      continue;
    }
    if (orderedItem.test(line)) {
      const items = [];
      while (index < lines.length && orderedItem.test(lines[index])) items.push(lines[index++].replace(orderedItem, ''));
      out.push(<ol key={key++}>{items.map((entry, item) => <li key={item}>{inline(entry)}</li>)}</ol>);
      continue;
    }
    const paragraph = [];
    while (index < lines.length && lines[index].trim() && !paragraphStop.test(lines[index]) && !ruleLine.test(lines[index])) {
      paragraph.push(lines[index++].trim());
    }
    out.push(<p key={key++}>{inline(paragraph.join(' '))}</p>);
  }
  return out;
}

export function Markdown({ value }) {
  return <div className="markdown">{blocks(value)}</div>;
}
