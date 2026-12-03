import { useRef, useState } from 'react';
import { WorkspaceDialog } from './workspace-dialog.jsx';

export function JsonEntryDialog({ collection, saveTemplate, chooseFile, chooseFolder, preview, addEntries, close, source }) {
  const [file, setFile] = useState(null);
  const [result, setResult] = useState(null);
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const inFlight = useRef(false);

  async function run(label, action) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(label);
    setError('');
    try { await action(); }
    catch (failure) { setError(failure.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')); }
    finally { inFlight.current = false; setPending(''); }
  }

  function selectFile() {
    return run('Opening JSON…', async () => {
      const next = await chooseFile();
      if (!next) return;
      setFile(next);
      setResult(null);
    });
  }

  function selectFolder() {
    return run('Opening folder…', async () => {
      const root = await chooseFolder(file.token);
      if (!root) return;
      setFile({ ...file, root });
      setResult(null);
    });
  }

  function review() {
    return run('Checking entries and copying preview files…', async () => {
      setResult(null);
      setResult(await preview(file.token));
    });
  }

  const errors = result?.rows.filter(row => row.errors.length).length ?? 0;
  const duplicates = result?.rows.filter(row => row.duplicate).length ?? 0;
  const cancel = () => run('Closing…', () => close(file?.token));
  return (
    <WorkspaceDialog className="bulk-import-dialog" title="Add from JSON" close={cancel} pending={Boolean(pending)}>
      <p>Describe posts in JSON for <strong>{collection.name}</strong>. The downloaded format lists every destination, its fields, and whether a field is required.</p>
      <div className="actions bulk-file-actions">
        <button type="button" className="button secondary" disabled={Boolean(pending)} onClick={() => run('Saving format…', saveTemplate)}>Download format</button>
        <button type="button" className={'button ' + (file ? 'secondary' : 'primary')} disabled={Boolean(pending)} onClick={selectFile}>{file ? 'Change JSON' : 'Choose JSON'}</button>
      </div>
      <details>
        <summary>Collection format</summary>
        <ul className="bulk-preview-list">
          {collection.destinations.map(destination => (
            <li key={destination.id}>
              <div><strong>{destination.name}</strong>{!destination.enabled && <small>Disabled</small>}
                <small>{destination.fields.filter(field => !field.archived)
                  .map(field => field.label + (field.required ? ' (required)' : '')).join(' · ') || 'No active fields'}</small>
              </div>
            </li>
          ))}
        </ul>
      </details>
      {file && <>
        <p className="bulk-file-name"><strong>{file.name}</strong> · {file.count} {file.count === 1 ? 'entry' : 'entries'}</p>
        <div className="bulk-import-folder">
          <div><strong>Folder for relative paths</strong><div>{file.root}</div></div>
          <button type="button" className="button secondary" disabled={Boolean(pending)} onClick={selectFolder}>Change folder</button>
        </div>
        <p className="bulk-hint">Image and file fields accept a path relative to this folder, a full local path, or <strong>shared</strong> for the entry artwork.</p>
      </>}
      {result && <section aria-label="Entry preview">
        <h3>{result.rows.length} {result.rows.length === 1 ? 'entry' : 'entries'} in preview</h3>
        {errors > 0 && <p className="error">{errors} {errors === 1 ? 'entry needs' : 'entries need'} attention. Fix the JSON and choose it again.</p>}
        {duplicates > 0 && <p>{duplicates} {duplicates === 1 ? 'entry repeats a title' : 'entries repeat titles'}. Review these before adding.</p>}
        <ol className="bulk-preview-list">
          {result.rows.map(row => <li key={row.line}>
            <div><small>Entry {row.line}</small><strong>{row.title || 'Untitled'}</strong>
              <small>{row.destinations.join(', ') || 'No destinations'}</small>
              {row.duplicate && <small>Possible duplicate title</small>}
              {row.errors.map((message, index) => <small className="error" key={index}>{message}</small>)}
            </div>
            {!!row.images.length && <div className="bulk-preview-images">
              {row.images.map(({ id, name, label }, index) => <img key={index} src={source(id, 'small')} alt={label + ' · ' + name} title={label + ' · ' + name} loading="lazy" />)}
            </div>}
          </li>)}
        </ol>
      </section>}
      {error && <p role="alert" className="error">{error}</p>}
      {pending && <p role="status">{pending}</p>}
      <div className="actions bulk-import-footer">
        <button type="button" className="button secondary" disabled={Boolean(pending)} onClick={cancel}>Cancel</button>
        {file && (result?.valid
          ? <button type="button" className="button primary" disabled={Boolean(pending)}
              onClick={() => run('Adding drafts…', () => addEntries(file.token))}>Add {result.rows.length} {result.rows.length === 1 ? 'draft' : 'drafts'}</button>
          : <button type="button" className="button primary" disabled={Boolean(pending)} onClick={review}>Preview entries</button>)}
      </div>
    </WorkspaceDialog>
  );
}
