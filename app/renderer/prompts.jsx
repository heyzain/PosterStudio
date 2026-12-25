import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Dropdown } from './dropdown.jsx';
import { Markdown } from './markdown.jsx';

const paths = {
  plus: 'M12 5v14M5 12h14',
  search: 'M15.5 15.5 20 20 M17 11a6 6 0 1 1-12 0 6 6 0 0 1 12 0z',
  copy: 'M8 8h12v12H8z M4 16V4h12',
  edit: 'M4 20h4l11-11-4-4L4 16z M13 5l4 4',
  trash: 'M4 7h16 M9 7V4h6v3 M6 7l1 13h10l1-13',
  prompt: 'M5 4h14v16H5z M8 8h8 M8 12h8 M8 16h5',
  folder: 'M3 6h7l2 2h9v11H3z',
  back: 'm14 6-6 6 6 6',
};

const kindLabels = { prompt: 'Prompt', note: 'Note' };
const kindName = kind => kindLabels[kind] ?? 'Prompt';

function Icon({ path }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d={path} /></svg>;
}

function NoteText({ value }) {
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const textRef = useRef(null);
  const id = useId();
  useEffect(() => {
    if (expanded) return;
    const text = textRef.current;
    const measure = () => setOverflows(text.scrollHeight > text.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(text);
    return () => observer.disconnect();
  }, [expanded, value]);
  return <>
    <div ref={textRef} id={id} className={'prompt-text' + (expanded ? '' : ' prompt-text-preview')}><Markdown value={value} /></div>
    {(overflows || expanded) && <button type="button" className="button quiet prompt-text-toggle" aria-expanded={expanded}
      aria-controls={id} onClick={() => setExpanded(!expanded)}>{expanded ? 'Show less' : 'Show more'}</button>}
  </>;
}

function CopyButton({ value, kind, dispatchAction }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef();
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy() {
    if (!await dispatchAction('copy', value)) return;
    clearTimeout(timer.current);
    setCopied(true);
    timer.current = setTimeout(() => setCopied(false), 1400);
  }
  return <button type="button" onClick={copy} className="button quiet prompt-copy" data-copied={copied || undefined}
    title={kind === 'prompt' ? 'Copy prompt text' : 'Copy as a prompt'} aria-label={copied ? 'Copied' : kind === 'prompt' ? 'Copy prompt text' : 'Copy note text'}>
    <Icon path={copied ? 'm5 12 4 4L19 6' : paths.copy} />{copied ? 'Copied' : 'Copy'}
  </button>;
}

function PromptCard({ item, project, dispatchAction }) {
  const label = kindName(item.kind);
  return (
    <article className="prompt-card" data-kind={item.kind}>
      <header className="prompt-card-head">
        <div className="prompt-card-heading">
          <span className={'prompt-kind prompt-kind-' + (item.kind === 'note' ? 'note' : 'prompt')}>{label}</span>
          <h2 className="prompt-card-title">{item.title}</h2>
        </div>
        <div className="prompt-card-actions">
          <CopyButton value={item.body} kind={item.kind} dispatchAction={dispatchAction} />
          <button type="button" className="button quiet prompt-icon" aria-label={'Edit ' + item.title} title={'Edit ' + label.toLowerCase()}
            onClick={() => dispatchAction('edit-prompt', item.id)}><Icon path={paths.edit} /></button>
          <button type="button" className="button quiet prompt-icon danger" aria-label={'Delete ' + item.title} title={'Delete ' + label.toLowerCase()}
            onClick={() => dispatchAction('delete-prompt', item.id)}><Icon path={paths.trash} /></button>
        </div>
      </header>
      {project && <p className="prompt-project"><Icon path={paths.folder} />{project.name}</p>}
      <NoteText value={item.body} />
      {item.tags.length > 0 && <div className="prompt-tags">
        {item.tags.map(tag => <span className="prompt-tag" key={tag}>{tag}</span>)}
      </div>}
    </article>
  );
}

export function PromptLibrary({ prompts, collections = [], countLabel, dispatchAction, icons }) {
  const [query, setQuery] = useState('');
  const [tag, setTag] = useState('');
  const [kind, setKind] = useState('all');
  const [project, setProject] = useState('all');
  const projects = useMemo(() => new Map(collections.map(collection => [collection.id, collection])), [collections]);
  const tags = useMemo(() => {
    const all = new Map();
    for (const prompt of prompts) for (const tag of prompt.tags) if (!all.has(tag.toLowerCase())) all.set(tag.toLowerCase(), tag);
    return [...all.values()].sort((a, b) => a.localeCompare(b));
  }, [prompts]);
  const activeTag = tags.find(entry => entry.toLowerCase() === tag.toLowerCase()) ?? '';
  const linkedProjects = useMemo(() => collections.filter(collection => prompts.some(prompt => prompt.collectionId === collection.id)), [collections, prompts]);
  const matches = useMemo(() => {
    const search = query.trim().toLowerCase();
    return prompts.filter(prompt => {
      if (kind !== 'all' && (prompt.kind === 'note' ? 'note' : 'prompt') !== kind) return false;
      if (project === 'none' && prompt.collectionId) return false;
      if (project !== 'all' && project !== 'none' && prompt.collectionId !== project) return false;
      if (activeTag && !prompt.tags.some(entry => entry.toLowerCase() === activeTag.toLowerCase())) return false;
      if (!search) return true;
      const linked = projects.get(prompt.collectionId)?.name ?? '';
      return [prompt.title, prompt.body, kindName(prompt.kind), linked, ...prompt.tags].some(value => value.toLowerCase().includes(search));
    });
  }, [prompts, query, activeTag, kind, project, projects]);
  const filtered = query || activeTag || kind !== 'all' || project !== 'all';
  const clearFilters = () => { setQuery(''); setTag(''); setKind('all'); setProject('all'); };
  return (
    <>
      <header className="page-head">
        <div><h1>Notes &amp; prompts</h1><p className="subtle">Keep AI prompts, brainstorm notes and ideas in one place. Write in Markdown and copy any card as a prompt.</p></div>
        <div className="actions">
          <button type="button" className="button primary" onClick={() => dispatchAction('new-prompt')}>
            <Icon path={(icons && icons.plus) || paths.plus} />New note
          </button>
        </div>
      </header>
      <div className="library-tools">
        <p className="results-count" role="status">{countLabel(matches.length, 'item')}</p>
        <div className="prompt-tools">
          <Dropdown className="prompt-tag-filter" label="Filter by type" value={kind} onValueChange={setKind}
            options={[['all', 'All types'], ['prompt', 'Prompts'], ['note', 'Notes']]} />
          {tags.length > 0 && <Dropdown className="prompt-tag-filter" label="Filter by topic" value={activeTag || 'all-tags'}
            onValueChange={value => setTag(value === 'all-tags' ? '' : value)}
            options={[['all-tags', 'All topics'], ...tags.map(entry => [entry, entry])]} />}
          {linkedProjects.length > 0 && <Dropdown className="prompt-tag-filter" label="Filter by collection" value={project} onValueChange={setProject}
            options={[['all', 'All collections'], ['none', 'No collection'], ...linkedProjects.map(collection => [collection.id, collection.name])]} />}
          <label className="search"><Icon path={paths.search} /><input type="search" aria-label="Find notes and prompts"
            placeholder="Find notes and prompts…" value={query} onChange={event => setQuery(event.target.value)} /></label>
        </div>
      </div>
      {matches.length ? <div className="prompt-grid">
        {matches.map(prompt => <PromptCard key={prompt.id} item={prompt} project={projects.get(prompt.collectionId)} dispatchAction={dispatchAction} />)}
      </div> : <div className="empty prompt-empty">
        <h3>{prompts.length ? 'Nothing matches your filters' : 'No notes yet'}</h3>
        {filtered ? <button type="button" className="button secondary" onClick={clearFilters}>Clear filters</button>
          : <button type="button" className="button secondary" onClick={() => dispatchAction('new-prompt')}>Add your first note or prompt</button>}
      </div>}
    </>
  );
}

function parseTopics(value) {
  return value.split(',').map(tag => tag.trim()).filter(Boolean);
}

export function PromptEditor({ prompt, collections = [], close, save }) {
  const [kind, setKind] = useState(prompt?.kind === 'note' ? 'note' : 'prompt');
  const [title, setTitle] = useState(prompt?.title ?? '');
  const [body, setBody] = useState(prompt?.body ?? '');
  const [tags, setTags] = useState((prompt?.tags ?? []).join(', '));
  const [project, setProject] = useState(prompt?.collectionId ?? '');
  const [tab, setTab] = useState('write');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  const bodyInput = useRef(null);
  const formId = useId();
  const headingId = useId();
  const label = kind === 'note' ? 'Note' : 'Prompt';

  useEffect(() => {
    bodyInput.current?.focus();
    window.scrollTo(0, 0);
    const onKey = event => { if (event.key === 'Escape' && !inFlight.current) close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  async function submit(event) {
    event.preventDefault();
    if (inFlight.current) return;
    if (!body.trim()) {
      setError('Text is required.');
      setTab('write');
      bodyInput.current?.focus();
      return;
    }
    inFlight.current = true;
    setPending(true);
    setError('');
    try {
      await save({ id: prompt?.id, title: title.trim(), body, tags: parseTopics(tags), kind, collectionId: project });
    } catch (failure) {
      setError(failure.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ''));
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return (
    <section className="prompt-page" aria-labelledby={headingId}>
      <header className="prompt-page-head">
        <div className="prompt-page-title">
          <button type="button" className="button secondary back" onClick={close}><Icon path={paths.back} />Notes &amp; prompts</button>
          <h1 id={headingId}>{prompt ? 'Edit ' + label.toLowerCase() : 'New ' + label.toLowerCase()}</h1>
        </div>
        <div className="actions">
          <button type="button" className="button quiet" disabled={pending} onClick={close}>Cancel</button>
          <button type="submit" form={formId} className="button primary" disabled={pending} aria-busy={pending || undefined}>
            {pending ? 'Saving…' : prompt ? 'Save changes' : 'Save ' + label.toLowerCase()}
          </button>
        </div>
      </header>
      <form id={formId} className="prompt-page-form" onSubmit={submit}>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="prompt-page-grid">
          <aside className="fields prompt-page-meta" aria-label={label + ' details'}>
            <div className="field"><span>Type</span>
              <div className="prompt-kind-picker" role="group" aria-label="Type">
                {['prompt', 'note'].map(value => <button type="button" key={value} className="prompt-kind-option"
                  aria-pressed={kind === value} onClick={() => setKind(value)}>{kindLabels[value]}
                  <small>{value === 'prompt' ? 'Ready to copy into AI' : 'Brainstorm or topic notes'}</small></button>)}
              </div>
            </div>
            <label className="field"><span>Title <small>(optional)</small></span>
              <input type="text" value={title} maxLength={150} placeholder="For example: Instagram caption hook"
                onChange={event => setTitle(event.target.value)} />
            </label>
            <div className="field"><span>Collection <small>(optional)</small></span>
              <Dropdown label="Link to a collection" value={project || 'none'} onValueChange={value => setProject(value === 'none' ? '' : value)}
                options={[['none', 'No collection'], ...collections.map(collection => [collection.id, collection.name])]} />
            </div>
            <label className="field"><span>Topics <small>(comma separated)</small></span>
              <input type="text" value={tags} placeholder="captions, hooks, seo"
                onChange={event => setTags(event.target.value)} />
            </label>
          </aside>
          <div className="field prompt-page-editor"><span>Text <small>(Markdown supported)</small></span>
            <div className="prompt-editor-tabs" role="tablist" aria-label="Editor mode">
              <button type="button" role="tab" id="prompt-tab-write" aria-selected={tab === 'write'} aria-controls="prompt-panel"
                className="prompt-editor-tab" onClick={() => { setTab('write'); bodyInput.current?.focus(); }}>Write</button>
              <button type="button" role="tab" id="prompt-tab-preview" aria-selected={tab === 'preview'} aria-controls="prompt-panel"
                className="prompt-editor-tab" onClick={() => setTab('preview')}>Preview</button>
            </div>
            {tab === 'write'
              ? <textarea ref={bodyInput} id="prompt-panel" role="tabpanel" aria-labelledby="prompt-tab-write" rows={16} value={body} maxLength={60000}
                placeholder={'Write in Markdown…\n\n# Big idea\n- first point\n- second point\n\n**Bold** and *italic* text.'}
                onChange={event => setBody(event.target.value)} />
              : <div id="prompt-panel" role="tabpanel" aria-labelledby="prompt-tab-preview" className="prompt-preview">
                {body.trim() ? <Markdown value={body} /> : <p className="subtle">Nothing to preview yet.</p>}
              </div>}
          </div>
        </div>
      </form>
    </section>
  );
}
