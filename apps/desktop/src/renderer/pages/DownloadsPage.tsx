import { useState } from 'react';
import type { AnalysisResult, AppSnapshot, DownloadProgress } from '../../shared/api.js';
import { api } from '../api.js';
import { formatBytes, offlineLabel } from '../format.js';

export function DownloadsPage(props: {
  snapshot: AppSnapshot;
  onRefresh: () => void;
  notify: (level: 'info' | 'warn' | 'error', message: string) => void;
}): JSX.Element {
  const [pageUrl, setPageUrl] = useState('');
  const [name, setName] = useState('');
  const [analysis, setAnalysis] = useState<AnalysisResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const analyze = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setAnalysis(null);
    try {
      const result = await api.analyzeUrl({ pageUrl: pageUrl.trim(), ...(name.trim() ? { name: name.trim() } : {}) });
      setAnalysis(result);
      props.notify('info', `Found ${result.summary.totalResources} resources.`);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const download = async (): Promise<void> => {
    if (!pageUrl.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.startDownload({
        pageUrl: pageUrl.trim(),
        ...(name.trim() ? { name: name.trim() } : {}),
        ...(analysis ? { analysis } : {}),
      });
      props.notify('info', 'Download started.');
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="page">
      <header className="page-header">
        <div>
          <h1>Downloads</h1>
          <p className="muted">Analyze an HTML5 game page, download what is legitimately available, and build a .dgf package.</p>
        </div>
        <button
          type="button"
          className="btn"
          onClick={async () => {
            try {
              const result = await api.importPackage();
              if (result) {
                props.notify('info', `Installed ${result.game.name}.`);
                props.onRefresh();
              }
            } catch (cause) {
              props.notify('error', (cause as Error).message);
            }
          }}
        >
          Import package
        </button>
      </header>

      <div className="panel">
        <h2>Add a game from a URL</h2>
        <div className="form-grid">
          <label>
            Game page URL
            <input
              type="url"
              className="input"
              placeholder="https://example.com/my-game"
              value={pageUrl}
              onChange={(event) => setPageUrl(event.target.value)}
            />
          </label>
          <label>
            Display name (optional)
            <input type="text" className="input" placeholder="My Game" value={name} onChange={(event) => setName(event.target.value)} />
          </label>
          <div className="form-actions">
            <button type="button" className="btn" onClick={() => void analyze()} disabled={busy || !pageUrl.trim()}>
              {busy && !analysis ? 'Analyzing…' : 'Analyze'}
            </button>
            <button type="button" className="btn primary" onClick={() => void download()} disabled={busy || !pageUrl.trim()}>
              Download and install
            </button>
          </div>
        </div>
        {error ? <div className="error-box">{error}</div> : null}
        {analysis ? <AnalysisCard analysis={analysis} /> : null}
      </div>

      <div className="panel">
        <h2>Jobs</h2>
        {props.snapshot.downloads.length === 0 ? (
          <p className="muted">No downloads yet. Use the form above or the Chrome extension.</p>
        ) : (
          <ul className="job-list">
            {props.snapshot.downloads.map((job) => (
              <JobRow key={job.jobId} job={job} onRefresh={props.onRefresh} notify={props.notify} />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function AnalysisCard({ analysis }: { analysis: AnalysisResult }): JSX.Element {
  const offline = offlineLabel(analysis.summary.offlineStatus);
  const kinds = new Map<string, number>();
  for (const resource of analysis.resources) kinds.set(resource.kind, (kinds.get(resource.kind) ?? 0) + 1);
  return (
    <div className="analysis-card">
      <div className="analysis-head">
        <div>
          <strong>{analysis.name}</strong>
          <div className="muted">
            {analysis.adapter} analyzer • {new URL(analysis.pageUrl).hostname}
          </div>
        </div>
        <span className={`status ${offline.tone}`}>{offline.text}</span>
      </div>
      <div className="analysis-stats">
        <span>{analysis.summary.totalResources} resources</span>
        <span>{analysis.summary.downloadable} downloadable</span>
        <span>{analysis.summary.unavailable + analysis.summary.restricted + analysis.summary.unknown} unavailable</span>
        <span>~{formatBytes(analysis.summary.estimatedBytes)}</span>
      </div>
      <div className="kind-list">
        {[...kinds.entries()].map(([kind, count]) => (
          <span key={kind} className="kind">
            {kind}: {count}
          </span>
        ))}
      </div>
      {analysis.summary.offlineReasons.length > 0 ? (
        <ul className="reasons">
          {analysis.summary.offlineReasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      ) : null}
      {analysis.warnings.length > 0 ? (
        <details>
          <summary>{analysis.warnings.length} package notes</summary>
          <ul className="reasons">
            {analysis.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function JobRow(props: {
  job: DownloadProgress;
  onRefresh: () => void;
  notify: (level: 'info' | 'warn' | 'error', message: string) => void;
}): JSX.Element {
  const active = ['analyzing', 'downloading', 'packaging'].includes(props.job.stage);
  return (
    <li className="job">
      <div className="job-head">
        <strong>{props.job.gameName}</strong>
        <span className={`stage ${props.job.stage}`}>{props.job.stage}</span>
      </div>
      <div className="progress" aria-label={`${props.job.percent}%`}>
        <div style={{ width: `${props.job.percent}%` }} />
      </div>
      <div className="job-meta">
        <span>{props.job.message ?? ''}</span>
        <span className="muted">
          {props.job.completedAssets}/{props.job.totalAssets} assets
          {props.job.bytesReceived > 0 ? ` • ${formatBytes(props.job.bytesReceived)}` : ''}
        </span>
      </div>
      {props.job.error ? <div className="error-box">{props.job.error}</div> : null}
      <div className="row-actions">
        {active ? (
          <button type="button" className="btn small" onClick={() => void api.cancelDownload(props.job.jobId)}>
            Cancel
          </button>
        ) : null}
        {props.job.packagePath ? (
          <button type="button" className="btn small" onClick={() => void api.showItemInFolder(props.job.packagePath!)}>
            Show package file
          </button>
        ) : null}
        {props.job.gameId ? (
          <button
            type="button"
            className="btn small primary"
            onClick={async () => {
              try {
                await api.launchGame(props.job.gameId!);
              } catch (error) {
                props.notify('error', (error as Error).message);
              }
            }}
          >
            Play
          </button>
        ) : null}
      </div>
    </li>
  );
}
