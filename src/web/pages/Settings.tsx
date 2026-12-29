import { CircleAlert, CircleCheck, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { SUBTITLE_LANGUAGES, type Connections, type ProwlarrImport, type Source, type SourceType } from '../../shared/api.ts';
import { SiteDialog } from '../components/SiteDialog.tsx';
import { Button, cx, Dialog, DialogForm, Failure, Field, IconButton, LoadState, Select, Switch, TextArea, TextInput } from '../components/ui.tsx';
import { api, ApiFailure, describe } from '../lib/api.ts';
import { languageList, languageText } from '../lib/format.ts';
import { useAction, useLoad, usePageTitle } from '../lib/hooks.ts';
import { useLang, useTexts, type Texts } from '../lib/i18n.ts';

function Status({ ok, children }: { ok: boolean; children: ReactNode }) {
  const Icon = ok ? CircleCheck : CircleAlert;
  return (
    <p className="flex items-start gap-2 text-sm">
      <Icon className={cx('mt-0.5 size-4 shrink-0', ok ? 'text-good' : 'text-bad')} aria-hidden />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

function SourceDialog({ source, onSaved, onClose }: { source: Source | null; onSaved: () => Promise<void>; onClose: () => void }) {
  const t = useTexts();
  const action = useAction();
  const [form, setForm] = useState({ name: source?.name ?? '', type: source?.type ?? ('torznab' as SourceType), url: '', apiKey: '' });
  const save = async (force: boolean) => {
    if (source) await api.put(`/sources/${source.id}`, { name: form.name, url: form.url, apiKey: form.apiKey, force });
    else await api.post('/sources', { ...form, force });
    await onSaved();
  };
  const code = action.failure instanceof ApiFailure ? action.failure.error?.code : undefined;
  const canForce = code?.startsWith('source-') && code !== 'source-key-again';
  if (form.type === 'site') return <SiteDialog source={source} onSaved={onSaved} onClose={onClose} />;
  return (
    <DialogForm
      title={source ? t.editSource : t.addSource}
      submit={t.testAndSave}
      action={action}
      onSubmit={() => save(false)}
      onClose={onClose}
      extra={canForce && <Button onClick={() => void action.run(() => save(true)).then((ok) => ok && onClose())}>{t.saveAnyway}</Button>}
    >
      {!source && (
        <Field label={t.sourceType}>
          {(props) => (
            <Select {...props} value={form.type} onChange={(event) => setForm({ ...form, type: event.target.value as SourceType })}>
              <option value="torznab">{t.torznab}</option>
              <option value="rss">{t.rss}</option>
              <option value="site">{t.site}</option>
            </Select>
          )}
        </Field>
      )}
      <Field label={t.sourceName}>{(props) => <TextInput {...props} required maxLength={100} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />}</Field>
      <Field label={t.sourceUrl} hint={source ? t.keepOld : form.type === 'torznab' ? t.torznabHint : t.rssHint}>
        {(props) => <TextInput {...props} required={!source} inputMode="url" placeholder={source?.address} value={form.url} onChange={(event) => setForm({ ...form, url: event.target.value })} />}
      </Field>
      {form.type === 'torznab' && (
        <Field label={t.apiKey} hint={source ? t.keepOld : t.apiKeyHint}>
          {(props) => <TextInput {...props} type="password" autoComplete="off" value={form.apiKey} onChange={(event) => setForm({ ...form, apiKey: event.target.value })} />}
        </Field>
      )}
    </DialogForm>
  );
}

function RemoveDialog({ source, onRemoved, onClose }: { source: Source; onRemoved: () => Promise<void>; onClose: () => void }) {
  const t = useTexts();
  const action = useAction();
  return (
    <DialogForm title={t.removeSource(source.name)} submit={t.remove} danger action={action} onClose={onClose} onSubmit={() => api.delete(`/sources/${source.id}`).then(onRemoved)}>
      <p className="text-muted">{t.removeSourceText}</p>
    </DialogForm>
  );
}

function abilitiesOf(t: Texts, { type, abilities }: Source): string {
  if (type === 'rss') return 'RSS';
  const can = abilities ? [abilities.search && t.canSearch.any, abilities.movieSearch && t.canSearch.movies, abilities.tvSearch && t.canSearch.series].filter(Boolean) : [];
  const kind = type === 'site' ? t.siteShort : 'Torznab';
  return can.length > 0 ? `${kind}: ${can.join(', ')}` : kind;
}

function SourceRow({ source, onChange, reload }: { source: Source; onChange: (source: Source) => void; reload: () => Promise<void> }) {
  const t = useTexts();
  const test = useAction();
  const toggle = useAction();
  const update = useAction();
  const [isUpdated, setIsUpdated] = useState(false);
  const [dialog, setDialog] = useState<'edit' | 'remove' | null>(null);
  // Only the last thing that was done has something to say. An older failure may not be true any more.
  const forget = () => {
    setIsUpdated(false);
    for (const action of [test, toggle, update]) action.clear();
  };
  return (
    <li className="py-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <Switch
          label={`${t.enabled}: ${source.name}`}
          checked={source.enabled}
          disabled={toggle.busy}
          onChange={(enabled) => {
            forget();
            void toggle.run(async () => onChange(await api.patch<Source>(`/sources/${source.id}`, { enabled })));
          }}
        />
        <div className={cx('min-w-0 flex-1 basis-56', !source.enabled && 'opacity-60')}>
          <h3 className="font-semibold break-words">{source.name}</h3>
          <p className="text-sm break-all text-muted">{source.address}</p>
          <p className="text-sm text-muted">{abilitiesOf(t, source)}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <Button
            small
            busy={test.busy}
            onClick={() => {
              forget();
              void test.run(async () => onChange(await api.post<Source>(`/sources/${source.id}/test`)));
            }}
          >
            {t.test}
          </Button>
          {source.site?.rulesUrl && (
            <Button
              small
              busy={update.busy}
              onClick={() => {
                forget();
                void update.run(async () => onChange(await api.post<Source>(`/sources/${source.id}/rules`, {}))).then(setIsUpdated);
              }}
            >
              {t.updateRules}
            </Button>
          )}
          <IconButton icon={Pencil} label={`${t.edit}: ${source.name}`} onClick={() => setDialog('edit')} />
          <IconButton icon={Trash2} label={`${t.remove}: ${source.name}`} onClick={() => setDialog('remove')} />
        </div>
      </div>
      <div className="mt-2 flex flex-col gap-2 sm:pl-15">
        {source.error ? <Status ok={false}>{describe(t, source.error)}</Status> : source.abilities && <Status ok>{t.works(source.abilities.found)}</Status>}
        {isUpdated && <Status ok>{t.rulesUpdated}</Status>}
        <Failure of={test.failure ?? update.failure ?? toggle.failure} />
      </div>
      {dialog === 'edit' && (
        <SourceDialog
          source={source}
          onSaved={() => {
            forget();
            return reload();
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'remove' && <RemoveDialog source={source} onRemoved={reload} onClose={() => setDialog(null)} />}
    </li>
  );
}

function ProwlarrDialog({ onSaved, onClose }: { onSaved: () => Promise<void>; onClose: () => void }) {
  const t = useTexts();
  const action = useAction();
  const [form, setForm] = useState({ url: '', apiKey: '' });
  const [result, setResult] = useState<ProwlarrImport | null>(null);
  return (
    <Dialog title={t.fromProwlarr} onClose={onClose}>
      {result ? (
        <div className="flex flex-col gap-4">
          <p className="font-semibold">{t.tookOver(result.added.length)}</p>
          {result.added.length > 0 && (
            <ul className="flex flex-col gap-3">
              {result.added.map((source, index) => (
                <li key={index}>
                  <p className="font-semibold break-words">{source.name}</p>
                  <Status ok={source.error === null}>{source.error ? describe(t, source.error) : source.enabled ? t.sourceWorks : t.offInProwlarr}</Status>
                </li>
              ))}
            </ul>
          )}
          {result.skipped.length > 0 && <p className="text-muted">{t.alreadyThere(result.skipped.join(', '))}</p>}
          <div className="flex justify-end">
            <Button look="main" onClick={onClose}>
              {t.close}
            </Button>
          </div>
        </div>
      ) : (
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void action.run(async () => {
              const answer = await api.post<ProwlarrImport>('/sources/prowlarr', form);
              await onSaved();
              setResult(answer);
            });
          }}
        >
          <p className="text-muted">{t.fromProwlarrText}</p>
          <Field label={t.prowlarrUrl} hint={t.prowlarrUrlHint}>
            {(props) => <TextInput {...props} required inputMode="url" value={form.url} onChange={(event) => setForm({ ...form, url: event.target.value })} />}
          </Field>
          <Field label={t.apiKey} hint={t.prowlarrKeyHint}>
            {(props) => <TextInput {...props} required type="password" autoComplete="off" value={form.apiKey} onChange={(event) => setForm({ ...form, apiKey: event.target.value })} />}
          </Field>
          <Failure of={action.failure} />
          <div className="flex flex-wrap justify-end gap-2">
            <Button look="quiet" onClick={onClose}>
              {t.cancel}
            </Button>
            <Button type="submit" look="main" busy={action.busy}>
              {t.takeOver}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

function Sources() {
  const t = useTexts();
  const sources = useLoad<Source[]>('/sources');
  const [isAdding, setIsAdding] = useState(false);
  const [isTaking, setIsTaking] = useState(false);
  return (
    <section className="rounded-2xl bg-panel p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 basis-64">
          <h2 className="font-title text-xl font-bold">{t.sources}</h2>
          <p className="mt-1 max-w-prose text-muted">{t.sourcesHint}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setIsTaking(true)}>{t.fromProwlarr}</Button>
          <Button look="main" icon={Plus} onClick={() => setIsAdding(true)}>
            {t.addSource}
          </Button>
        </div>
      </div>
      {!sources.data ? (
        <div className="mt-4">
          <LoadState of={sources} />
        </div>
      ) : sources.data.length === 0 ? (
        <div className="mt-5 rounded-xl bg-page px-5 py-8">
          <p className="font-semibold">{t.noSources}</p>
          <p className="mt-1 max-w-prose text-muted">{t.noSourcesHint}</p>
        </div>
      ) : (
        <ul className="mt-3 -mb-3 divide-y divide-line">
          {sources.data.map((source) => (
            <SourceRow
              key={source.id}
              source={source}
              reload={sources.reload}
              onChange={(changed) => sources.set(sources.data!.map((item) => (item.id === changed.id ? changed : item)))}
            />
          ))}
        </ul>
      )}
      {isTaking && <ProwlarrDialog onSaved={sources.reload} onClose={() => setIsTaking(false)} />}
      {isAdding && <SourceDialog source={null} onSaved={sources.reload} onClose={() => setIsAdding(false)} />}
    </section>
  );
}

function JellyfinDialog({ url, onSaved, onClose }: { url: string; onSaved: () => Promise<void>; onClose: () => void }) {
  const t = useTexts();
  const action = useAction();
  const [form, setForm] = useState({ url, username: '', password: '' });
  return (
    <DialogForm title={t.jellyfinChange} submit={t.save} action={action} onClose={onClose} onSubmit={() => api.put('/connections/jellyfin', form).then(onSaved)}>
      <p className="text-muted">
        {t.jellyfinIntro} {t.jellyfinChangeText}
      </p>
      <Field label={t.jellyfinUrl} hint={t.jellyfinUrlHint}>
        {(props) => <TextInput {...props} required inputMode="url" value={form.url} onChange={(event) => setForm({ ...form, url: event.target.value })} />}
      </Field>
      <Field label={t.adminName}>{(props) => <TextInput {...props} required autoComplete="username" value={form.username} onChange={(event) => setForm({ ...form, username: event.target.value })} />}</Field>
      <Field label={t.password}>{(props) => <TextInput {...props} type="password" autoComplete="current-password" value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} />}</Field>
    </DialogForm>
  );
}

function TmdbDialog({ onSaved, onClose }: { onSaved: () => Promise<void>; onClose: () => void }) {
  const t = useTexts();
  const action = useAction();
  const [key, setKey] = useState('');
  return (
    <DialogForm title={t.tmdbChange} submit={t.save} action={action} onClose={onClose} onSubmit={() => api.put('/connections/tmdb', { key }).then(onSaved)}>
      <Field label={t.tmdbKey}>{(props) => <TextInput {...props} required type="password" value={key} onChange={(event) => setKey(event.target.value)} />}</Field>
    </DialogForm>
  );
}

function QBittorrentDialog({ current, onSaved, onClose }: { current: Connections['qbittorrent']; onSaved: () => Promise<void>; onClose: () => void }) {
  const t = useTexts();
  const action = useAction();
  const [form, setForm] = useState({ url: current?.url ?? '', name: current?.name ?? '', password: '' });
  return (
    <DialogForm
      title={t.qbittorrentTitle}
      submit={t.testAndSave}
      action={action}
      onClose={onClose}
      onSubmit={() => api.put('/connections/qbittorrent', form).then(onSaved)}
      extra={
        current && (
          <Button className="mr-auto" onClick={() => void action.run(() => api.delete('/connections/qbittorrent').then(onSaved)).then((ok) => ok && onClose())}>
            {t.disconnect}
          </Button>
        )
      }
    >
      <p className="text-muted">{t.qbittorrentIntro}</p>
      <Field label={t.qbittorrentUrl} hint={t.qbittorrentUrlHint}>
        {(props) => <TextInput {...props} required inputMode="url" value={form.url} onChange={(event) => setForm({ ...form, url: event.target.value })} />}
      </Field>
      <Field label={t.username} hint={t.qbittorrentNameHint}>
        {(props) => <TextInput {...props} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />}
      </Field>
      <Field label={t.password}>{(props) => <TextInput {...props} type="password" value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} />}</Field>
    </DialogForm>
  );
}

function LibraryDialog({ current, savePath, onSaved, onClose }: { current: Connections['library']; savePath: string | null; onSaved: () => Promise<void>; onClose: () => void }) {
  const t = useTexts();
  const action = useAction();
  const [form, setForm] = useState({
    downloadsThere: current?.downloadsThere ?? savePath ?? '',
    downloadsHere: current?.downloadsHere ?? '',
    movies: current?.movies ?? '',
    series: current?.series ?? '',
    copy: current?.copy ?? false,
  });
  const folder = (key: 'downloadsThere' | 'downloadsHere' | 'movies' | 'series', label: string, hint?: string) => (
    <Field label={label} {...(hint ? { hint } : {})}>
      {(props) => <TextInput {...props} required spellCheck={false} value={form[key]} onChange={(event) => setForm({ ...form, [key]: event.target.value })} />}
    </Field>
  );
  return (
    <DialogForm
      title={t.library}
      submit={t.testAndSave}
      action={action}
      onClose={onClose}
      onSubmit={() => api.put('/connections/library', form).then(onSaved)}
      extra={
        current && (
          <Button className="mr-auto" onClick={() => void action.run(() => api.delete('/connections/library').then(onSaved)).then((ok) => ok && onClose())}>
            {t.disconnect}
          </Button>
        )
      }
    >
      <p className="text-muted">{t.libraryIntro}</p>
      {folder('downloadsThere', t.downloadsThere, t.downloadsThereHint)}
      {folder('downloadsHere', t.downloadsHere, t.downloadsHereHint)}
      {folder('movies', t.moviesFolder, t.folderHint)}
      {folder('series', t.seriesFolder)}
      <label className="flex min-h-10 items-center gap-3">
        <input type="checkbox" className="size-5 shrink-0 accent-main" checked={form.copy} onChange={(event) => setForm({ ...form, copy: event.target.checked })} />
        <span>
          {t.allowCopy}
          <span className="block text-sm text-muted">{t.allowCopyHint}</span>
        </span>
      </label>
    </DialogForm>
  );
}

function SubtitlesDialog({ current, onSaved, onClose }: { current: Connections['opensubtitles']; onSaved: () => Promise<void>; onClose: () => void }) {
  const t = useTexts();
  const lang = useLang();
  const action = useAction();
  const [form, setForm] = useState({
    apiKey: '',
    name: current?.name ?? '',
    password: '',
    languages: current?.languages ?? [lang as string],
    auto: current?.auto ?? true,
    skipSpoken: current?.skipSpoken ?? false,
  });
  const toggle = (code: string) => setForm({ ...form, languages: form.languages.includes(code) ? form.languages.filter((item) => item !== code) : [...form.languages, code] });
  const secret = (key: 'apiKey' | 'password', label: string, hint?: string) => (
    <Field label={label} {...(current ? { hint: t.keepOld } : hint ? { hint } : {})}>
      {(props) => <TextInput {...props} type="password" autoComplete="off" required={!current} value={form[key]} onChange={(event) => setForm({ ...form, [key]: event.target.value })} />}
    </Field>
  );
  const option = (key: 'auto' | 'skipSpoken', label: string, hint: string) => (
    <label className="flex min-h-10 items-center gap-3">
      <input type="checkbox" className="size-5 shrink-0 accent-main" checked={form[key]} onChange={(event) => setForm({ ...form, [key]: event.target.checked })} />
      <span>
        {label}
        <span className="block text-sm text-muted">{hint}</span>
      </span>
    </label>
  );
  return (
    <DialogForm
      title={t.subtitlesTitle}
      submit={t.testAndSave}
      action={action}
      onClose={onClose}
      onSubmit={() => api.put('/connections/opensubtitles', form).then(onSaved)}
      extra={
        current && (
          <Button className="mr-auto" onClick={() => void action.run(() => api.delete('/connections/opensubtitles').then(onSaved)).then((ok) => ok && onClose())}>
            {t.disconnect}
          </Button>
        )
      }
    >
      <p className="text-muted">
        {t.opensubtitlesIntro}{' '}
        <a href="https://www.opensubtitles.com/consumers" target="_blank" rel="noreferrer" className="text-main hover:underline">
          {t.opensubtitlesLink}
        </a>
      </p>
      {secret('apiKey', t.apiKey, t.opensubtitlesKeyHint)}
      <Field label={t.username} hint={t.opensubtitlesNameHint}>
        {(props) => <TextInput {...props} required autoComplete="off" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />}
      </Field>
      {secret('password', t.password)}
      <fieldset>
        <legend className="mb-1.5 font-semibold">{t.subtitleLanguages}</legend>
        <div className="grid grid-cols-2 gap-x-4 sm:grid-cols-3">
          {SUBTITLE_LANGUAGES.map((code) => (
            <label key={code} className="flex min-h-10 items-center gap-2.5">
              <input type="checkbox" className="size-5 shrink-0 accent-main" checked={form.languages.includes(code)} disabled={form.languages.length === 1 && form.languages[0] === code} onChange={() => toggle(code)} />
              <span className="min-w-0 break-words">{languageText(code, lang, t)}</span>
            </label>
          ))}
        </div>
        <p className="mt-1 text-sm text-muted">{t.subtitleLanguagesHint}</p>
      </fieldset>
      {option('auto', t.autoSubtitles, t.autoSubtitlesHint)}
      {option('skipSpoken', t.skipSpoken, t.skipSpokenHint)}
    </DialogForm>
  );
}

function TrackersDialog({ current, onSaved, onClose }: { current: string[]; onSaved: () => Promise<void>; onClose: () => void }) {
  const t = useTexts();
  const action = useAction();
  const [text, setText] = useState(current.join('\n'));
  const save = () => api.put('/options', { trackers: text.split(/\s+/).filter(Boolean) }).then(onSaved);
  return (
    <DialogForm title={t.trackers} submit={t.save} action={action} onClose={onClose} onSubmit={save}>
      <Field label={t.trackersField} hint={t.trackersHint}>
        {(props) => <TextArea {...props} rows={5} value={text} onChange={(event) => setText(event.target.value)} />}
      </Field>
    </DialogForm>
  );
}

function ConnectionsSection() {
  const t = useTexts();
  const lang = useLang();
  const option = useAction();
  const connections = useLoad<Connections>('/connections');
  const [dialog, setDialog] = useState<'jellyfin' | 'tmdb' | 'qbittorrent' | 'library' | 'opensubtitles' | 'trackers' | null>(null);
  const { data } = connections;
  return (
    <section className="rounded-2xl bg-panel p-5 sm:p-6">
      <h2 className="font-title text-xl font-bold">{t.connections}</h2>
      {!data ? (
        <LoadState of={connections} />
      ) : (
        <ul className="mt-2 -mb-3 divide-y divide-line">
          <li className="flex flex-wrap items-center justify-between gap-3 py-4">
            <div className="min-w-0">
              <h3 className="font-semibold">Jellyfin</h3>
              <p className="mb-1 text-sm break-all text-muted">{data.jellyfin.url}</p>
              <Status ok={data.jellyfin.ok}>{data.jellyfin.ok ? `${t.connected}: ${data.jellyfin.name}, ${data.jellyfin.version}` : t.notConnected}</Status>
            </div>
            <Button small onClick={() => setDialog('jellyfin')}>
              {t.change}
            </Button>
          </li>
          <li className="flex flex-wrap items-center justify-between gap-3 py-4">
            <div className="min-w-0">
              <h3 className="mb-1 font-semibold">TMDB</h3>
              <Status ok={data.tmdb.ok}>{data.tmdb.ok ? t.connected : t.tmdbBad}</Status>
            </div>
            <Button small onClick={() => setDialog('tmdb')}>
              {t.change}
            </Button>
          </li>
          <li className="flex flex-wrap items-center justify-between gap-3 py-4">
            <div className="min-w-0 flex-1 basis-56">
              <h3 className="font-semibold">qBittorrent</h3>
              {data.qbittorrent && <p className="mb-1 text-sm break-all text-muted">{data.qbittorrent.url}</p>}
              <Status ok={data.qbittorrent !== null && data.qbittorrent.error === null}>
                {!data.qbittorrent ? t.notSetUp : data.qbittorrent.error ? describe(t, data.qbittorrent.error) : `${t.connected}: ${data.qbittorrent.version}`}
              </Status>
            </div>
            <Button small look={data.qbittorrent ? 'normal' : 'main'} onClick={() => setDialog('qbittorrent')}>
              {data.qbittorrent ? t.change : t.setUp}
            </Button>
          </li>
          <li className="flex flex-wrap items-center justify-between gap-3 py-4">
            <div className="min-w-0 flex-1 basis-56">
              <h3 className="font-semibold">{t.library}</h3>
              {data.library && <p className="mb-1 text-sm break-all text-muted">{[data.library.movies, data.library.series].join(', ')}</p>}
              <Status ok={data.library !== null && data.library.error === null}>{!data.library ? t.libraryOff : data.library.error ? describe(t, data.library.error) : t.libraryOn}</Status>
            </div>
            <Button small look={data.library ? 'normal' : 'main'} onClick={() => setDialog('library')}>
              {data.library ? t.change : t.setUp}
            </Button>
          </li>
          <li className="flex flex-wrap items-center justify-between gap-3 py-4">
            <div className="min-w-0 flex-1 basis-56">
              <h3 className="font-semibold">{t.subtitlesTitle}</h3>
              {data.opensubtitles && <p className="mb-1 text-sm text-muted">OpenSubtitles.com, {languageList(data.opensubtitles.languages, lang, t)}</p>}
              <Status ok={data.opensubtitles !== null && data.opensubtitles.error === null}>
                {!data.opensubtitles ? t.subtitlesOff : data.opensubtitles.error ? describe(t, data.opensubtitles.error) : data.opensubtitles.auto ? t.subtitlesAuto : t.subtitlesByHand}
              </Status>
            </div>
            <Button small look="normal" onClick={() => setDialog('opensubtitles')}>
              {data.opensubtitles ? t.change : t.setUp}
            </Button>
          </li>
          <li className="flex items-center justify-between gap-4 py-4">
            <div className="min-w-0">
              <h3 className="font-semibold">{t.verifyPeers}</h3>
              <p className="mt-0.5 max-w-prose text-sm text-muted">{t.verifyPeersHint}</p>
              <Failure of={option.failure} />
            </div>
            <Switch
              label={t.verifyPeers}
              checked={data.verifyPeers}
              disabled={option.busy}
              onChange={(verifyPeers) => void option.run(() => api.put('/options', { verifyPeers }).then(() => connections.set({ ...data, verifyPeers })))}
            />
          </li>
          <li className="flex items-center justify-between gap-4 py-4">
            <div className="min-w-0">
              <h3 className="font-semibold">{t.trackers}</h3>
              <p className="mt-0.5 max-w-prose text-sm text-muted">{t.trackersHint}</p>
              <p className="mt-1 text-sm">{t.trackersCount(data.trackers.length)}</p>
            </div>
            <Button small look="normal" onClick={() => setDialog('trackers')}>
              {data.trackers.length ? t.change : t.setUp}
            </Button>
          </li>
        </ul>
      )}
      {dialog === 'jellyfin' && data && <JellyfinDialog url={data.jellyfin.url} onSaved={connections.reload} onClose={() => setDialog(null)} />}
      {dialog === 'qbittorrent' && data && <QBittorrentDialog current={data.qbittorrent} onSaved={connections.reload} onClose={() => setDialog(null)} />}
      {dialog === 'library' && data && <LibraryDialog current={data.library} savePath={data.defaultSavePath} onSaved={connections.reload} onClose={() => setDialog(null)} />}
      {dialog === 'opensubtitles' && data && <SubtitlesDialog current={data.opensubtitles} onSaved={connections.reload} onClose={() => setDialog(null)} />}
      {dialog === 'trackers' && data && <TrackersDialog current={data.trackers} onSaved={connections.reload} onClose={() => setDialog(null)} />}
      {dialog === 'tmdb' && <TmdbDialog onSaved={connections.reload} onClose={() => setDialog(null)} />}
    </section>
  );
}

export function Settings() {
  const t = useTexts();
  usePageTitle(t.settings);
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 pt-4 sm:pt-8">
      <h1 className="font-title text-3xl font-bold">{t.settings}</h1>
      <Sources />
      <ConnectionsSection />
    </div>
  );
}
