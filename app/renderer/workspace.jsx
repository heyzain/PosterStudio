import * as ToggleGroup from '@radix-ui/react-toggle-group';
import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { attachmentArtwork, destinationArtwork } from './artwork-preview.js';
import { AssistantDialog } from './assistant-dialog.jsx';
import { AssistantSettings } from './assistant-settings.jsx';
import { CollectionWizard } from './collection-wizard.jsx';
import { JsonEntryDialog } from './json-entry-dialog.jsx';
import { CollectionSettings } from './collection-settings.jsx';
import { DestinationDialog } from './destination-dialog.jsx';
import { destinationLabels } from './destination-labels.js';
import { Dropdown } from './dropdown.jsx';
import { plannedDateLabel, plannedTimeLabel } from './local-dates.js';
import { PlanDialog } from './plan-dialog.jsx';
import { PostEditor } from './post-editor.jsx';
import { PromptEditor, PromptLibrary } from './prompts.jsx';
import { WindowControls } from './window-title-bar.jsx';
import { WorkspaceDialog } from './workspace-dialog.jsx';

const WorkspaceAction = createContext(null);
const paths = {
  settings: 'M4 7h16 M4 17h16 M9 4v6 M15 14v6',
  calendar: 'M4 6h16v15H4z M8 3v6 M16 3v6 M4 11h16',
  prompt: 'M5 4h14v16H5z M8 8h8 M8 12h8 M8 16h5',
  check: 'm5 12 4 4L19 6',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z M12 7v5l3 2',
  alert: 'M12 9v4m0 4h.01M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
  right: 'm9 6 6 6-6 6',
  search: 'M15.5 15.5 20 20 M17 11a6 6 0 1 1-12 0 6 6 0 0 1 12 0z',
  copy: 'M8 8h12v12H8z M4 16V4h12',
  moon: 'M20 15a9 9 0 0 1-11-11 9 9 0 1 0 11 11z',
  sun: 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5 M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0z',
};
const dateFormat = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric' });

function Icon({ path }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d={path} /></svg>;
}

function Action({ name, value, className = 'button', children, disabled, ...props }) {
  const { dispatch, actionProgress } = useContext(WorkspaceAction);
  const progress = actionProgress(name, value);
  return <button type="button" className={className} onClick={() => dispatch(name, value)} {...props}
    disabled={disabled || Boolean(progress)} aria-busy={Boolean(progress) || undefined}>{progress ?? children}</button>;
}

function PillTabs({ label, items }) {
  const { dispatch } = useContext(WorkspaceAction);
  const trackRef = useRef(null);
  const indicatorRef = useRef(null);
  const glideRef = useRef(null);
  const placedRef = useRef(false);
  const suppressClick = useRef(false);
  const latest = useRef({ items, dispatch });
  latest.current = { items, dispatch };
  const current = (items.find(item => item.current) ?? items[0]).key;
  const currentRef = useRef(current);
  currentRef.current = current;

  useLayoutEffect(() => {
    const track = trackRef.current;
    const indicator = indicatorRef.current;
    if (!track || !indicator) return;
    const place = animate => {
      const tab = track.querySelector(`[data-key="${CSS.escape(current)}"]`);
      if (!tab) return;
      if (!animate) indicator.style.transition = 'none';
      indicator.style.transform = `translateX(${tab.offsetLeft}px)`;
      indicator.style.width = `${tab.offsetWidth}px`;
      indicator.dataset.visible = '';
      if (!animate) {
        void indicator.offsetWidth;
        indicator.style.transition = '';
      }
      const left = tab.offsetLeft - 24;
      const right = tab.offsetLeft + tab.offsetWidth + 24;
      if (left < track.scrollLeft) track.scrollTo({ left, behavior: animate ? 'smooth' : 'auto' });
      else if (right > track.scrollLeft + track.clientWidth) track.scrollTo({ left: right - track.clientWidth, behavior: animate ? 'smooth' : 'auto' });
    };
    place(placedRef.current);
    placedRef.current = true;
    let lastWidth = track.getBoundingClientRect().width;
    const observer = new ResizeObserver(() => {
      const width = track.getBoundingClientRect().width;
      if (Math.abs(width - lastWidth) < 0.5) return;
      lastWidth = width;
      place(false);
    });
    observer.observe(track);
    return () => observer.disconnect();
  }, [current]);

  useEffect(() => {
    const track = trackRef.current;
    const glide = glideRef.current;
    if (!track || !glide) return;
    const controller = new AbortController();
    const { signal } = controller;
    let shown = false;
    const place = tab => {
      const bounds = track.getBoundingClientRect();
      const rect = tab.getBoundingClientRect();
      const x = rect.left - bounds.left + track.scrollLeft - track.clientLeft;
      const y = rect.top - bounds.top + track.scrollTop - track.clientTop;
      if (!shown) glide.style.transition = 'opacity 180ms ease';
      glide.style.transform = `translate(${x}px, ${y}px)`;
      glide.style.width = `${rect.width}px`;
      glide.style.height = `${rect.height}px`;
      if (!shown) {
        void glide.offsetWidth;
        glide.style.transition = '';
        shown = true;
      }
      glide.dataset.visible = '';
    };
    const hide = () => {
      shown = false;
      delete glide.dataset.visible;
    };
    for (const type of ['pointerover', 'focusin']) {
      track.addEventListener(type, event => {
        const tab = event.target instanceof Element ? event.target.closest('[data-pill-tab]') : null;
        if (tab && track.contains(tab)) place(tab);
      }, { signal });
    }
    track.addEventListener('pointerleave', hide, { signal });
    track.addEventListener('focusout', event => {
      const inside = event.relatedTarget instanceof Node && track.contains(event.relatedTarget);
      if (!inside && !track.matches(':hover')) hide();
    }, { signal });

    const tabAt = (x, y) => {
      const node = document.elementFromPoint(x, y);
      const tab = node instanceof Element ? node.closest('[data-pill-tab]') : null;
      return tab && track.contains(tab) ? tab : null;
    };
    const currentTab = () => track.querySelector(`[data-key="${CSS.escape(currentRef.current)}"]`);
    const moveIndicator = tab => {
      const indicator = indicatorRef.current;
      if (!indicator || !tab) return;
      indicator.style.transform = `translateX(${tab.offsetLeft}px)`;
      indicator.style.width = `${tab.offsetWidth}px`;
    };
    let drag = null;
    let target = null;
    const setTarget = tab => {
      if (target && target !== tab) delete target.dataset.target;
      target = tab || null;
      if (target) target.dataset.target = '';
    };
    const revert = () => {
      const tab = currentTab();
      if (!tab) return;
      setTarget(tab);
      moveIndicator(tab);
    };
    const finish = (event, commit) => {
      const active = drag;
      if (!active || event.pointerId !== active.pointerId) return;
      drag = null;
      if (target) delete target.dataset.target;
      target = null;
      delete track.dataset.dragging;
      hide();
      if (!active.moved) return;
      suppressClick.current = true;
      setTimeout(() => { suppressClick.current = false; }, 0);
      const tab = commit ? tabAt(event.clientX, event.clientY) : null;
      const key = tab?.dataset.key;
      if (key && key !== currentRef.current) {
        const item = latest.current.items.find(entry => entry.key === key);
        if (item) {
          latest.current.dispatch(item.action);
          return;
        }
      }
      const home = currentTab();
      if (home) moveIndicator(home);
    };
    track.addEventListener('pointerdown', event => {
      if (event.pointerType === 'touch' || event.button !== 0) return;
      const tab = event.target instanceof Element ? event.target.closest('[data-pill-tab]') : null;
      if (!tab || !track.contains(tab)) return;
      drag = { start: tab.dataset.key, x: event.clientX, pointerId: event.pointerId, moved: false };
    }, { signal });
    track.addEventListener('pointermove', event => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      if (!drag.moved) {
        if (Math.abs(event.clientX - drag.x) < 6) return;
        drag.moved = true;
        track.dataset.dragging = '';
        hide();
        try { track.setPointerCapture(event.pointerId); } catch { /* pointer already released */ }
        revert();
      }
      const tab = tabAt(event.clientX, event.clientY);
      if (tab) {
        setTarget(tab);
        moveIndicator(tab);
      } else revert();
    }, { signal });
    track.addEventListener('pointerup', event => finish(event, true), { signal });
    track.addEventListener('pointercancel', event => finish(event, false), { signal });
    return () => controller.abort();
  }, []);

  const onClickCapture = event => {
    if (!suppressClick.current) return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <nav className="studio-nav" aria-label={label} ref={trackRef} onClickCapture={onClickCapture}>
      <span className="pill-glide" ref={glideRef} aria-hidden="true" />
      <span className="pill-indicator" ref={indicatorRef} aria-hidden="true" />
      {items.map(item => <Action key={item.key} name={item.action} className="pill-tab" data-pill-tab="" data-key={item.key}
        data-selected={item.current || undefined} aria-current={item.current ? 'page' : undefined}>
        <Icon path={item.icon} />{item.label}</Action>)}
    </nav>
  );
}

function Header({ screen, light, icons, ready, openSettings }) {
  const themeLabel = light ? 'Switch to dark mode' : 'Switch to light mode';
  return (
    <header className="studio-toolbar">
      <div className="toolbar-inner">
        <Action name="home" className="brand plain"><img src="../assets/logo.svg" alt="" />Poster Studio</Action>
        <PillTabs label="Poster Studio" items={[
          { key: 'home', action: 'home', icon: icons.folder, label: 'Collections', current: screen !== 'calendar' && screen !== 'prompts' },
          { key: 'calendar', action: 'calendar', icon: paths.calendar, label: 'Calendar', current: screen === 'calendar' },
          { key: 'prompts', action: 'prompts', icon: paths.prompt, label: 'Notes', current: screen === 'prompts' },
        ]} />
        <div className="header-actions">
          <button type="button" className="chrome-button" aria-label="Settings" aria-haspopup="dialog"
            title="Settings" onClick={openSettings} disabled={!ready}><Icon path={paths.settings} /></button>
          <Action name="theme" className="chrome-button theme-button" aria-label={themeLabel} title={themeLabel}><Icon path={light ? paths.moon : paths.sun} /></Action>
          <WindowControls />
        </div>
      </div>
    </header>
  );
}

function CollectionIcon({ collection, icons, source }) {
  return collection.icon ? <img className="mini-logo" alt="" src={source(collection.icon)} /> : <Icon path={icons[collection.mark] ?? icons.folder} />;
}

function PlatformBadge({ destination, label = destination.name, icons, solidIcons, source }) {
  const { type, icon } = destination;
  return (
    <span className="badge platform" data-platform={type}>
      <span className={solidIcons[type] && !icon ? 'platform-icon solid' : 'platform-icon'}>
        {icon ? <img src={source(icon)} alt="" /> : <Icon path={solidIcons[type] ?? icons[type] ?? icons.website} />}
      </span>
      <span className="destination-label">{label}</span>
    </span>
  );
}

function Empty({ title, children, className = '' }) {
  return <div className={`empty ${className}`}><h3>{title}</h3>{children}</div>;
}

function PageHeading({ title, subtitle, children }) {
  return <header className="page-head"><div><h1>{title}</h1>{subtitle && <p className="subtle">{subtitle}</p>}</div>{children}</header>;
}

function formatDay(value) {
  return dateFormat.format(new Date(value.length === 10 ? value + 'T12:00' : value));
}

function PostDate({ post }) {
  return post.created && <time dateTime={post.created}>{dateFormat.format(new Date(post.created))}</time>;
}

function targetDate(post) {
  const selected = post.records.filter(record => record.selected);
  const scheduled = selected.filter(record => record.status === 'scheduled' && record.planned)
    .map(record => record.planned).sort();
  if (scheduled.length) return scheduled[0];
  const published = selected.filter(record => record.status === 'published')
    .map(record => record.published || record.planned).filter(Boolean).sort();
  if (published.length) return published.at(-1);
  const planned = selected.map(record => record.planned).filter(Boolean).sort();
  return planned[0] || post.created;
}

function PostTargetDate({ post }) {
  const value = targetDate(post);
  if (!value) return null;
  return <time dateTime={value}>{formatDay(value)}</time>;
}

function Artwork({ asset, source, fallback, alt = '', post = false, thumbnail = false }) {
  return <span className={'cover' + (post ? ' post-cover' : '')}>{asset
    ? <img src={source(asset, thumbnail ? 'cover' : undefined)} alt={alt} loading={thumbnail ? 'lazy' : undefined} decoding={thumbnail ? 'async' : undefined} />
    : fallback}</span>;
}

function Card({ name, value, label, title, metadata, platforms, platformLabels, icon, children, ...visuals }) {
  return (
    <Action name={name} value={value} className={'card' + (name === 'view-item' ? ' collection-post' : '')} aria-label={label}>
      {children}
      <span className="card-info">
        <span className="card-label">
          <span><strong className="card-name">{icon}{title}</strong><span className="count">{metadata}</span></span>
          <span className="open-icon"><Icon path={paths.right} /></span>
        </span>
        {platforms.length > 0 && <span className="platforms">
          {platforms.map(destination => <PlatformBadge key={destination.id} destination={destination} label={platformLabels.get(destination.id)} {...visuals} />)}
        </span>}
      </span>
    </Action>
  );
}

function Archived({ entries, name, restore }) {
  return entries.length > 0 && (
    <details className="collection-destinations archive-list">
      <summary>Archived {name} ({entries.length})</summary>
      {entries.map(entry => (
        <div className="row" key={entry.id}><span>{entry.name ?? entry.title}</span><Action name={restore} value={entry.id} className="button quiet">Restore</Action></div>
      ))}
    </details>
  );
}

function PostRow({ name, value, post, children, trailing, icons, source }) {
  return (
    <Action name={name} value={value} className="post-card">
      {post.artwork ? <img src={source(post.artwork, 'small')} alt="" loading="lazy" decoding="async" /> : <span className="post-thumb-empty"><Icon path={icons.image} /></span>}
      <span><strong className="post-card-title">{post.title}</strong>{children}</span>
      {trailing}
      <Icon path={paths.right} />
    </Action>
  );
}

function RecentPosts({ collections, activeItems, ...visuals }) {
  const [sort, setSort] = useState('newest');
  const entries = useMemo(() => {
    const posts = collections.flatMap(collection => activeItems(collection).map(post => ({ collection, post })));
    const direction = sort === 'newest' ? -1 : 1;
    return posts.sort((a, b) => direction * (a.post.created ?? '').localeCompare(b.post.created ?? '')).slice(0, 6);
  }, [collections, activeItems, sort]);
  return (
    <section className="recent-posts" aria-labelledby="recent-posts-title">
      <div className="recent-posts-header">
        <h2 id="recent-posts-title">Recent posts</h2>
        <Dropdown className="post-sort" label="Sort recent posts" value={sort} onValueChange={setSort}
          options={[[ 'newest', 'Newest first' ], [ 'oldest', 'Oldest first' ]]} />
      </div>
      {entries.length ? <ul className="recent-list">
        {entries.map(({ collection, post }) => (
          <li key={post.id}>
            <PostRow name="recent-item" value={collection.id + ':' + post.id} post={post} {...visuals}>
              <span className="post-card-meta">{collection.name} · <PostDate post={post} /></span>
            </PostRow>
          </li>
        ))}
      </ul> : <Empty title="No posts yet" />}
    </section>
  );
}

function Collections({ collections, activeItems, countLabel, ...visuals }) {
  const [query, setQuery] = useState('');
  const active = useMemo(() => collections.filter(collection => !collection.archived), [collections]);
  const matches = active.filter(collection =>
    [collection.name, collection.description, ...collection.destinations.map(destination => destination.name)]
      .some(value => value?.toLowerCase().includes(query.trim().toLowerCase())));
  return (
    <>
      <PageHeading title="Collections">
        <div className="actions">
          <Action name="choose-backup" className="button secondary">Restore backup</Action>
          <Action name="create" className="button primary"><Icon path={visuals.icons.plus} />Create collection</Action>
        </div>
      </PageHeading>
      <div className="collections-workspace">
        <section className="collection-library" aria-label="Collection library">
          <div className="library-tools">
            <p className="results-count" role="status">{countLabel(matches.length, 'collection')}</p>
            <label className="search"><Icon path={paths.search} /><input type="search" aria-label="Find collections" placeholder="Find collections…" value={query} onChange={event => setQuery(event.target.value)} /></label>
          </div>
          <div className="collections">
            {matches.map(collection => {
              const posts = activeItems(collection);
              const cover = collection.cover || posts.find(post => post.artwork)?.artwork;
              return (
                <Card key={collection.id} name="open-collection" value={collection.id} label={'Open ' + collection.name}
                  title={collection.name} metadata={countLabel(posts.length, 'post')}
                  platforms={collection.destinations.filter(destination => destination.enabled)} platformLabels={destinationLabels(collection.destinations)}
                  icon={<span className="collection-badge"><CollectionIcon collection={collection} {...visuals} /></span>} {...visuals}>
                  <Artwork asset={cover} source={visuals.source} thumbnail fallback={<CollectionIcon collection={collection} {...visuals} />} />
                </Card>
              );
            })}
            {!matches.length && <Empty title={active.length ? 'No collections match your search' : 'No collections yet'} />}
          </div>
        </section>
        <RecentPosts collections={active} activeItems={activeItems} {...visuals} />
      </div>
      <Archived entries={collections.filter(collection => collection.archived)} name="collections" restore="restore-collection" />
    </>
  );
}

function FilterControl({ label, choices, value, onChange }) {
  const noFilter = 'no-filter';
  return (
    <label className="filter-control">{label}
      <Dropdown className="filter-dropdown" value={value || noFilter} onValueChange={choice => onChange(choice === noFilter ? '' : choice)}
        options={choices.map(([choice, text]) => [choice || noFilter, text])} />
    </label>
  );
}

function CollectionDestinations({ destinations, ...visuals }) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <button type="button" className="button secondary" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        Destinations <span className="destination-count">{destinations.length}</span>
      </button>
      {open && <WorkspaceDialog className="destinations-dialog" title="Publishing destinations" close={close}>
        <ul className="destination-summary">
          {destinations.map(destination => (
            <li className="row" key={destination.id}>
              <div>
                <PlatformBadge destination={destination} {...visuals} />
                {destination.url && <small className="destination-detail">{destination.url}</small>}
                <small className="destination-detail">{destination.fields.filter(field => !field.archived).map(field => field.label).join(' · ') || 'No active fields'}</small>
              </div>
              {!destination.enabled && <small>Disabled</small>}
            </li>
          ))}
        </ul>
        <footer className="wizard-actions">
          <button type="button" className="button" onClick={close}>Close</button>
        </footer>
      </WorkspaceDialog>}
    </>
  );
}

function Collection({ collection, selected, posts, filteredPosts, search, filter, sort, statusLabels, countLabel, updatePosts, choosePlatform, status, postNumber, publicationProgress, ...visuals }) {
  const clearFilters = () => { updatePosts({ search: '', filter: 'all' }); choosePlatform(''); };
  const labels = destinationLabels(collection.destinations);
  return (
    <>
      <Action name="home" className="button secondary back"><Icon path={visuals.icons.back} />All collections</Action>
      <PageHeading title={<><span className="collection-badge"><CollectionIcon collection={collection} {...visuals} /></span>{collection.name}</>}>
        <div className="actions">
          {collection.destinations.length > 0 && <CollectionDestinations destinations={collection.destinations} {...visuals} />}
          <Action name="settings" className="button secondary">Collection settings</Action>
          <Action name="json-entry" className="button secondary">Add from JSON</Action>
          <Action name="new-item" className="button primary"><Icon path={visuals.icons.plus} />Add post</Action>
        </div>
      </PageHeading>
      {collection.description && <p className="collection-description">{collection.description}</p>}
      <div className="view-filters">
        <label className="filter-control">Find posts<input type="search" placeholder="Title, copy, tags, notes, or number" value={search} onChange={event => updatePosts({ search: event.target.value })} /></label>
        <FilterControl label="Platform" value={selected?.id ?? ''} onChange={choosePlatform} choices={[[ '', 'All posts' ], ...collection.destinations.filter(destination => destination.enabled).map(destination => [destination.id, labels.get(destination.id)])]} />
        <FilterControl label="Status" value={filter} onChange={filter => updatePosts({ filter })} choices={[[ 'all', 'Any status' ], ...Object.entries(statusLabels), ...(!selected ? [['partial', 'Partially published']] : [])]} />
        <FilterControl label="Sort" value={sort} onChange={sort => updatePosts({ sort })} choices={[[ 'newest', 'Newest first' ], [ 'oldest', 'Oldest first' ], [ 'title', 'Title A–Z' ], [ 'updated', 'Recently edited' ]]} />
      </div>
      <p className="results-count post-result-count" role="status">{countLabel(filteredPosts.length, 'post')}</p>
      {filteredPosts.length ? <div className="collection-posts">
        {filteredPosts.map(post => (
          <Card key={post.id} name="view-item" value={post.id} label={'Open ' + post.title} title={post.title}
            metadata={<>Post {postNumber(post)} · <PostTargetDate post={post} /> · {status(post) === 'partial' ? publicationProgress(post) : statusLabels[status(post)]}</>}
            platforms={collection.destinations.filter(destination => post.records.some(record => record.selected && record.id === destination.id))} platformLabels={labels} {...visuals}>
            <Artwork asset={post.artwork} source={visuals.source} post thumbnail fallback={<Icon path={visuals.icons.image} />} />
          </Card>
        ))}
      </div> : <Empty className="collection-empty" title={posts.length ? 'No matching posts' : 'No posts yet'}>
        {posts.length ? <button type="button" className="button secondary" onClick={clearFilters}>Clear filters</button> : <Action name="new-item" className="button secondary">Add post</Action>}
      </Empty>}
      <Archived entries={collection.items.filter(post => post.archived)} name="posts" restore="restore-item" />
    </>
  );
}

function Copy({ value, label = 'Copy', accessibleLabel }) {
  const { dispatch } = useContext(WorkspaceAction);
  const [copied, setCopied] = useState(false);
  const timer = useRef();
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy() {
    if (!await dispatch('copy', value)) return;
    clearTimeout(timer.current);
    setCopied(true);
    timer.current = setTimeout(() => setCopied(false), 1400);
  }
  return <button type="button" onClick={copy} className="button quiet copy-control" aria-label={accessibleLabel} data-copied={copied || undefined}>
    <Icon path={paths.copy} />{copied ? 'Copied' : label}
  </button>;
}

function PostText({ value, label }) {
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const textRef = useRef(null);
  const id = useId();
  useEffect(() => {
    if (expanded) return;
    const text = textRef.current;
    const measure = () => setOverflows(text.scrollHeight > text.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(text);
    return () => observer.disconnect();
  }, [expanded, value]);

  return <>
    <div ref={textRef} id={id} className={expanded ? undefined : 'post-text-preview'}>{value}</div>
    {(overflows || expanded) && <button type="button" className="button quiet post-text-toggle" aria-expanded={expanded}
      aria-controls={id} aria-label={`${expanded ? 'Show less of' : 'Show more of'} ${label}`} onClick={() => setExpanded(!expanded)}>
      {expanded ? 'Show less' : 'Show more'}
    </button>}
  </>;
}

function PostField({ label, type, options, value, item, collectionId, source, previewAsset }) {
  if (value == null || value === '' || (Array.isArray(value) && !value.length)) return null;
  if (type === 'file' && value === 'shared' && !item.artwork) return null;
  let display = value;
  let imageAsset;
  if (type === 'checkbox') display = value ? 'Yes' : 'No';
  if (type === 'select') display = options.find(option => option.id === value)?.label ?? value;
  if (type === 'file') {
    display = value === 'shared' ? 'Shared artwork' : value.name;
    imageAsset = value === 'shared' ? item.artwork : attachmentArtwork(value);
  }
  const tags = Array.isArray(display) ? display : undefined;
  return (
    <div className="post-field">
      <dt>{label}{imageAsset
        ? <Action name="show-artwork" value={{ collectionId, itemId: item.id, assetId: imageAsset }}
            className="button quiet copy-control" aria-label={`Show ${label} in folder`}>Show in folder</Action>
        : <Copy value={tags ? tags.join(', ') : String(display)} label={tags ? 'Copy all' : type === 'file' ? 'Copy name' : 'Copy'} accessibleLabel={'Copy ' + label.toLowerCase()} />}</dt>
      <dd>
        {tags ? <span className="copy-tags">{tags.map(tag => <Copy key={tag} value={tag} label={tag} accessibleLabel={'Copy tag ' + tag} />)}</span>
          : type === 'long' || type === 'text' ? <PostText value={display} label={label} /> : display}
        {imageAsset && imageAsset !== previewAsset && <img className="field-image" src={source(imageAsset)} alt={label} />}
      </dd>
    </div>
  );
}

function PublishAction({ collection, item, record }) {
  const published = record.status === 'published';
  return <Action name={published ? 'undo-published' : 'mark-published'} value={[collection.id, item.id, record.id].join(':')}
    className={published ? 'button quiet' : 'button'}>{published ? 'Undo published' : 'Mark published'}</Action>;
}

function PostDetail({ postView, itemStatus, postNumber, statusLabels, publicationProgress, ...visuals }) {
  const { item, collection, destinationId, backLabel } = postView;
  const labels = destinationLabels(collection.destinations);
  const channels = item.records.filter(record => record.selected).flatMap(record => {
    const destination = collection.destinations.find(entry => entry.id === record.id);
    return destination ? [{ record, destination }] : [];
  });
  const channel = channels.find(({ record }) => record.id === destinationId) ?? channels[0];
  const platformArtwork = destinationArtwork(channel?.destination, channel?.record);
  const previewAsset = platformArtwork ?? item.artwork;
  const artworkTarget = { collectionId: collection.id, itemId: item.id, assetId: previewAsset };
  const destinationLabel = labels.get(channel?.destination.id);
  const artworkAlt = platformArtwork ? `${item.title} artwork for ${destinationLabel}` : `Shared artwork for ${item.title}`;
  const hasNotes = item.master || item.notes;
  const status = itemStatus(item);
  return (
    <div className="post-screen">
      <Action name="back-to-posts" className="button secondary back"><Icon path={visuals.icons.back} />{backLabel}</Action>
      <PageHeading title={item.title} subtitle={['Post ' + postNumber(item), collection.name, status === 'partial' ? publicationProgress(item) : statusLabels[status]].join(' · ')}>
        <div className="actions">
          <Action name="archive-item" value={item.id} className="button quiet danger">Archive</Action>
          <Action name="export-item" value={item.id} className="button secondary">Export post</Action>
          <Action name="edit-item" value={item.id} className="button primary">Edit post</Action>
        </div>
      </PageHeading>
      <div className={'post-detail' + (channel ? '' : ' post-without-platforms')}>
        <section className="post-artwork-pane" aria-labelledby="post-artwork-title">
          <h2 id="post-artwork-title" className="destination-label">{platformArtwork ? destinationLabel + ' artwork' : 'Artwork'}</h2>
          <figure className="detail-cover">
            <Artwork asset={previewAsset} source={visuals.source} alt={artworkAlt} post fallback={<Icon path={visuals.icons.image} />} />
            {item.created && <figcaption>Added <PostDate post={item} /></figcaption>}
          </figure>
          {previewAsset && <div className="actions post-art-actions">
            <Action name="show-artwork" value={artworkTarget}>Show in folder</Action>
            <Action name="copy-artwork-folder" value={artworkTarget} className="button secondary">
              <Icon path={paths.copy} />Copy folder path
            </Action>
          </div>}
          {hasNotes && <dl className="post-fields">
            <PostField label="Master text" type="long" value={item.master} />
            <PostField label="Internal notes" type="long" value={item.notes} />
          </dl>}
        </section>
        {channel && <section className="post-settings" aria-labelledby="post-platforms">
          <h2 id="post-platforms">Platforms</h2>
          <ToggleGroup.Root className="platform-options" type="single" aria-labelledby="post-platforms" value={channel.record.id}
            onValueChange={value => value && visuals.dispatchAction('preview-destination', value)}>
            {channels.map(({ destination }) => (
              <ToggleGroup.Item className="button" key={destination.id} value={destination.id} aria-controls="post-fields">
                <PlatformBadge destination={destination} label={labels.get(destination.id)} {...visuals} />
              </ToggleGroup.Item>
            ))}
          </ToggleGroup.Root>
          <div className="post-publication">
            <p className="publish-meta">
              {statusLabels[channel.record.status]}
              {channel.record.planned && <> · <strong className="post-planned-date">
                Planned <time dateTime={channel.record.planned}>{plannedDateLabel(channel.record.planned)}</time>
              </strong></>}
              {channel.record.published && <> · Published <time dateTime={channel.record.published}>{channel.record.published.replace('T', ' ')}</time></>}
            </p>
            <PublishAction collection={collection} item={item} record={channel.record} />
          </div>
          <dl className="post-fields" id="post-fields">
            {channel.destination.fields.filter(field => !field.archived).map(field =>
              <PostField key={`${channel.record.id}:${field.id}`} {...field} value={channel.record.values[field.id]}
                item={item} collectionId={collection.id} source={visuals.source} previewAsset={previewAsset} />)}
            <PostField label="Published URL" value={channel.record.url} />
          </dl>
        </section>}
      </div>
    </div>
  );
}

function Calendar({ monthTitle, destinationChoices, labels, collections, calendarCollection, calendarDestination, updateCalendar, days, heading, rows, statusLabels, countLabel, ...visuals }) {
  return (
    <>
      <PageHeading title="Calendar" subtitle={monthTitle}>
        <div className="cal-nav">
          <Action name="today" className="button quiet calendar-today">Today</Action>
          <Action name="prev-month" className="button quiet" aria-label="Previous month"><Icon path={visuals.icons.back} /></Action>
          <Action name="next-month" className="button quiet" aria-label="Next month"><Icon path={paths.right} /></Action>
        </div>
      </PageHeading>
      <div className="view-filters">
        <FilterControl label="Collection" value={calendarCollection} onChange={collection => updateCalendar({ collection })} choices={[[ '', 'All collections' ], ...collections.map(collection => [collection.id, collection.name])]} />
        <FilterControl label="Platform" value={calendarDestination} onChange={destination => updateCalendar({ destination })} choices={[[ '', 'All platforms' ], ...destinationChoices]} />
        <Action name="plan" className="button primary">Plan a post</Action>
      </div>
      <div className="studio-calendar">
        <div className="cal-head">{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(label => <span key={label}>{label}</span>)}</div>
        <div className="cal-grid">
          {days.map(({ date, key, count, publishedCount, overdueCount, today, outside, selected }) => {
            const complete = count > 0 && publishedCount === count;
            const overdue = overdueCount > 0;
            const summary = !count ? 'No publications' : overdue
              ? `${overdueCount} overdue, ${publishedCount} of ${count} publications published`
              : `${publishedCount} of ${count} publications published`;
            return (
              <Action key={key} name="day" value={key} className={'calendar-day' + (outside ? ' day-outside' : '')}
                data-state={count > 0 ? (complete ? 'complete' : overdue ? 'overdue' : 'pending') : undefined}
                aria-current={today ? 'date' : undefined} aria-label={`${key}, ${summary}`} title={summary}
                aria-pressed={selected} aria-controls="calendar-agenda">
                <time dateTime={key}>{date}</time>
                {count > 0 && <span className="day-count" data-complete={complete || undefined} data-overdue={!complete && overdue || undefined} data-pending={!complete && !overdue || undefined} aria-hidden="true">
                  {complete && <Icon path={paths.check} />}
                  {!complete && overdue && <Icon path={paths.alert} />}
                  {publishedCount === 0 && !overdue && <Icon path={paths.clock} />}
                  {publishedCount > 0 ? `${publishedCount}/${count}` : count}
                  <span className="day-count-word">{publishedCount > 0 ? 'published' : overdue ? 'overdue' : 'pending'}</span>
                </span>}
              </Action>
            );
          })}
        </div>
      </div>
      <section className="calendar-agenda" id="calendar-agenda" aria-labelledby="agenda-title">
        <div className="agenda-heading"><h2 id="agenda-title">{heading}</h2><p role="status">{countLabel(rows.length, 'publication')}</p></div>
        {rows.length ? <ul className="agenda-list">
          {rows.map(({ collection, item, record, destination, date, time, overdue }) => {
            const key = [collection.id, item.id, destination.id].join(':');
            const published = record.status === 'published';
            return <li className="agenda-item" key={key} data-overdue={overdue || undefined}>
              <PostRow name="calendar-item" value={key} post={item}
                trailing={<PlatformBadge destination={destination} label={labels.get(destination.id)} {...visuals} />} {...visuals}>
                <span className="post-card-meta">{collection.name}</span>
                <span className="post-card-meta agenda-publication">
                  {time && (!published || record.published) &&
                    <time className={published ? undefined : 'agenda-deadline'} dateTime={date + 'T' + time}>
                      {!published && <Icon path={paths.clock} />}{time}
                    </time>}
                  {!time && !published && <span>{plannedTimeLabel}</span>}
                  <span className="agenda-status" data-status={record.status} data-overdue={overdue || undefined}>{overdue ? 'Overdue' : statusLabels[record.status]}</span>
                  {published && record.planned && record.planned !== record.published &&
                    <span>Planned <time dateTime={record.planned}>{plannedDateLabel(record.planned)}</time></span>}
                </span>
              </PostRow>
              <PublishAction collection={collection} item={item} record={record} />
            </li>;
          })}
        </ul> : <p className="empty">No publications for this date.</p>}
      </section>
    </>
  );
}

function BackupPreview({ name, description, posts, archivedPosts, destinations, files, close, restore, countLabel }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);

  async function confirmRestore() {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError('');
    try { await restore(); }
    catch (failure) { setError(failure.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')); }
    finally { inFlight.current = false; setPending(false); }
  }

  return (
    <WorkspaceDialog className="plan-dialog" title="Restore collection backup" close={close} pending={pending}>
      <div className="block wizard-inset fields destination-label">
        <h3>{name}</h3>
        {description && <p className="subtle">{description}</p>}
        <p>{[countLabel(posts, 'post'), archivedPosts ? `${archivedPosts} archived` : '', countLabel(files, 'file')].filter(Boolean).join(' · ')}</p>
        <p className="subtle">{destinations.length ? destinations.join(', ') : 'No publishing destinations'}</p>
      </div>
      <p className="subtle">This restores the backup as a separate collection.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <footer className="wizard-actions">
        <button type="button" className="button quiet" disabled={pending} onClick={close}>Cancel</button>
        <button type="button" className="button primary" disabled={pending} aria-busy={pending || undefined} onClick={confirmRestore}>{pending ? 'Restoring…' : 'Restore as new collection'}</button>
      </footer>
    </WorkspaceDialog>
  );
}

export function Workspace({ screen, light, collection, calendar, postView, ready, error, dispatchAction, actionProgress, collectionEditor, settings, destinationTool, postEditor, promptEditor, plan, backupPreview, jsonEntry, pickAsset, fetchIcon, discardDraftAssets, destinationPresets, savedWebsites, settingsNotice, assistant, ...props }) {
  const [assistantPanel, setAssistantPanel] = useState('');
  const [assistantExpanded, setAssistantExpanded] = useState(false);
  const [assistantSettingsVersion, setAssistantSettingsVersion] = useState(0);
  const closeAssistantSettings = () => {
    setAssistantPanel('');
    setAssistantSettingsVersion(version => version + 1);
  };
  return (
    <WorkspaceAction.Provider value={{ dispatch:dispatchAction, actionProgress }}>
      <div className="studio-app">
        <div className="studio-toolbar-dock">
          <Header screen={screen} light={light} icons={props.icons} ready={ready}
            openSettings={() => { setAssistantPanel('settings'); setAssistantExpanded(true); }} />
        </div>
        <main id="page" className="studio-main min-w-0">
          {error ? <Empty title="Could not open your workspace"><p>{error}</p></Empty> :
            !ready ? <p className="empty" role="status">Opening your workspace.</p> :
            <div hidden={Boolean(postView) || Boolean(promptEditor)}>
              {screen === 'prompts' ? <PromptLibrary prompts={props.prompts} collections={props.collections} countLabel={props.countLabel} dispatchAction={dispatchAction} icons={props.icons} /> :
                screen === 'calendar' ? <Calendar {...props} {...calendar} /> :
                collection ? <Collection key={collection.id} collection={collection} {...props} /> : <Collections {...props} />}
            </div>}
          {postView && <PostDetail key={postView.item.id} postView={postView} dispatchAction={dispatchAction} {...props} />}
          {promptEditor && <PromptEditor {...promptEditor} collections={props.collections} />}
          {collectionEditor && <CollectionWizard {...collectionEditor}
            pickAsset={pickAsset} fetchIcon={fetchIcon} discardDraftAssets={discardDraftAssets} destinations={destinationPresets} websites={savedWebsites} source={props.source}
            renderBadge={destination => <PlatformBadge destination={destination} {...props} />}
            renderMark={collection => <CollectionIcon collection={collection} {...props} />} />}
          {settings && collection && <CollectionSettings collection={collection} presets={destinationPresets}
            notice={settingsNotice}
            close={() => dispatchAction('close-settings')} dispatch={dispatchAction} actionProgress={actionProgress}
            renderBadge={destination => <PlatformBadge destination={destination} {...props} />} />}
          {destinationTool && <DestinationDialog {...destinationTool} pickAsset={pickAsset} fetchIcon={fetchIcon} discardDraftAssets={discardDraftAssets}
            renderBadge={destination => <PlatformBadge destination={destination} {...props} />} />}
          {postEditor && <PostEditor {...postEditor} pickAsset={pickAsset} discardDraftAssets={discardDraftAssets} source={props.source} statusLabels={props.statusLabels}
            showArtwork={(asset, onError) => dispatchAction('show-artwork', asset, onError)} artworkProgress={asset => actionProgress('show-artwork', asset)}
            renderBadge={(destination, label) => <PlatformBadge destination={destination} label={label} {...props} />} />}
          {plan && <PlanDialog {...plan} postNumber={props.postNumber} />}
          {backupPreview && <BackupPreview {...backupPreview} countLabel={props.countLabel} />}
          {jsonEntry && <JsonEntryDialog {...jsonEntry} source={props.source} />}
          {ready && assistant && <AssistantDialog assistant={assistant} collections={props.collections} source={props.source}
            expanded={assistantExpanded} setExpanded={setAssistantExpanded}
            settingsVersion={assistantSettingsVersion} openSettings={() => setAssistantPanel('settings')} />}
          {assistantPanel === 'settings' && <AssistantSettings assistant={assistant}
            close={closeAssistantSettings} />}
        </main>
      </div>
    </WorkspaceAction.Provider>
  );
}
