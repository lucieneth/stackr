import { useState } from 'react';
import type { SiteField, SiteInfo, Source } from '../../shared/api.ts';
import { api, ApiFailure } from '../lib/api.ts';
import { useAction } from '../lib/hooks.ts';
import { useTexts } from '../lib/i18n.ts';
import { Button, DialogForm, Field, Notice, Select, TextInput } from './ui.tsx';

interface Rules {
  /** Empty while the source keeps the rules it has. */
  text: string;
  url: string;
  site: SiteInfo;
}

const valuesOf = (fields: SiteField[]) => Object.fromEntries(fields.map(({ name, value }) => [name, value]));

function SiteInput({ field, value, onChange }: { field: SiteField; value: string; onChange: (value: string) => void }) {
  const t = useTexts();
  // Rules are written in English. The two fields that most sites have get our own words.
  const label = field.name === 'username' ? t.username : field.name === 'password' ? t.password : field.label;
  if (field.type === 'checkbox') {
    return (
      <label className="flex min-h-10 items-center gap-3">
        <input type="checkbox" className="size-5 shrink-0 accent-main" checked={value === 'true'} onChange={(event) => onChange(String(event.target.checked))} />
        <span className="font-semibold">{label}</span>
      </label>
    );
  }
  return (
    <Field label={label} hint={field.hasValue && field.type === 'password' && t.keepOld}>
      {(props) =>
        field.type === 'select' ? (
          <Select {...props} value={value} onChange={(event) => onChange(event.target.value)}>
            {field.options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        ) : (
          <TextInput
            {...props}
            type={field.type}
            autoComplete={field.type === 'password' ? 'new-password' : 'off'}
            required={field.isRequired && !field.hasValue}
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
        )
      }
    </Field>
  );
}

/** Adds or changes a site that Stackr reads by itself. First its rules, then its address and login. */
export function SiteDialog({ source, onSaved, onClose }: { source: Source | null; onSaved: () => Promise<void>; onClose: () => void }) {
  const t = useTexts();
  const reading = useAction();
  const saving = useAction();
  const old = source?.site ?? null;
  const [rules, setRules] = useState<Rules | null>(old && { text: '', url: old.rulesUrl, site: old });
  const [isChoosing, setIsChoosing] = useState(!old);
  const [text, setText] = useState('');
  const [url, setUrl] = useState(old?.rulesUrl ?? '');
  const [name, setName] = useState(source?.name ?? '');
  const [link, setLink] = useState(old?.link ?? '');
  const [values, setValues] = useState<Record<string, string>>(old ? valuesOf(old.fields) : {});

  if (isChoosing || !rules) {
    const readRules = async () => {
      const answer = await api.post<{ rules: string; site: SiteInfo }>('/sources/rules', { rules: text, rulesUrl: url });
      const fields = answer.site.fields.map((field) => ({ ...field, hasValue: old?.fields.some((item) => item.name === field.name && item.hasValue) ?? false }));
      setRules({ text: answer.rules, url, site: { ...answer.site, fields } });
      setName(name || answer.site.title);
      setLink(link || answer.site.links[0] || '');
      setValues({ ...valuesOf(fields), ...Object.fromEntries(fields.filter((field) => values[field.name]).map((field) => [field.name, values[field.name]!])) });
      setIsChoosing(false);
    };
    return (
      <DialogForm title={source ? t.changeRules : t.addSite} submit={t.next} action={reading} onSubmit={readRules} onDone={() => {}} onClose={onClose}>
        <p className="text-muted">{t.rulesText}</p>
        <Field label={t.rulesFile}>
          {(props) => (
            <input
              {...props}
              type="file"
              accept=".yml,.yaml"
              className="w-full text-sm text-muted file:mr-3 file:min-h-10 file:rounded-xl file:border file:border-solid file:border-line file:bg-page file:px-3.5 file:font-semibold file:text-ink"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void reading.run(async () => setText(await file.text()));
                else setText('');
              }}
            />
          )}
        </Field>
        <Field label={t.rulesUrl} hint={t.rulesUrlHint}>
          {(props) => <TextInput {...props} required={!text} inputMode="url" value={url} onChange={(event) => setUrl(event.target.value)} />}
        </Field>
      </DialogForm>
    );
  }

  const save = async (force: boolean) => {
    const body = { name, link, values, rules: rules.text, rulesUrl: rules.url, force };
    if (source) await api.put(`/sources/${source.id}/site`, body);
    else await api.post('/sources/site', body);
    await onSaved();
  };
  const code = saving.failure instanceof ApiFailure ? saving.failure.error?.code : undefined;
  const canForce = code?.startsWith('source-') && code !== 'source-key-again' && code !== 'source-login-missing';
  const links = rules.site.links.includes(link) ? rules.site.links : [link, ...rules.site.links];
  return (
    <DialogForm
      title={source ? t.editSource : t.addSite}
      submit={t.testAndSave}
      action={saving}
      onSubmit={() => save(false)}
      onClose={onClose}
      extra={canForce && <Button onClick={() => void saving.run(() => save(true)).then((ok) => ok && onClose())}>{t.saveAnyway}</Button>}
    >
      {rules.site.hasChallenge && <Notice kind="warn">{t.siteChallenge}</Notice>}
      <Field label={t.sourceName}>{(props) => <TextInput {...props} required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} />}</Field>
      <Field label={t.sourceUrl}>
        {(props) => (
          <Select {...props} value={link} onChange={(event) => setLink(event.target.value)}>
            {links.map((item) => (
              <option key={item}>{item}</option>
            ))}
          </Select>
        )}
      </Field>
      {rules.site.fields.map((field) => (
        <SiteInput key={field.name} field={field} value={values[field.name] ?? ''} onChange={(value) => setValues({ ...values, [field.name]: value })} />
      ))}
      {source && (
        <div>
          <Button small onClick={() => setIsChoosing(true)}>
            {t.changeRules}
          </Button>
        </div>
      )}
    </DialogForm>
  );
}
