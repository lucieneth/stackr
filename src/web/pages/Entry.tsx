import { useState, type ReactNode } from 'react';
import type { Me } from '../../shared/api.ts';
import { LanguageButton } from '../App.tsx';
import { Logo } from '../components/Logo.tsx';
import { Button, Failure, Field, TextInput } from '../components/ui.tsx';
import { api, ApiFailure } from '../lib/api.ts';
import { useAction, usePageTitle } from '../lib/hooks.ts';
import { useTexts } from '../lib/i18n.ts';
import { useSession } from '../lib/session.tsx';

function EntryPage({ title, intro, children }: { title: string; intro: string; children: ReactNode }) {
  usePageTitle(title);
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center px-5 py-10">
      <div className="mb-8 flex items-center justify-between">
        <span className="flex items-center gap-2.5 font-title text-xl font-bold">
          <Logo /> Stackr
        </span>
        <LanguageButton />
      </div>
      <h1 className="font-title text-3xl font-bold">{title}</h1>
      <p className="mt-2 mb-7 text-muted">{intro}</p>
      {children}
    </main>
  );
}

export function SignIn() {
  const t = useTexts();
  const { enter } = useSession();
  const action = useAction();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  return (
    <EntryPage title={t.signIn} intro={t.signInIntro}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void action.run(async () => enter(await api.post<Me>('/login', { username, password })));
        }}
      >
        <Field label={t.username}>{(props) => <TextInput {...props} required autoFocus autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} />}</Field>
        <Field label={t.password}>{(props) => <TextInput {...props} type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} />}</Field>
        <Failure of={action.failure} />
        <Button type="submit" look="main" busy={action.busy} className="mt-2">
          {t.signIn}
        </Button>
      </form>
    </EntryPage>
  );
}

export function Setup() {
  const t = useTexts();
  const { enter } = useSession();
  const action = useAction();
  const [isCodeRight, setIsCodeRight] = useState(false);
  const [form, setForm] = useState({ code: '', jellyfinUrl: '', username: '', password: '', tmdbKey: '' });
  const bind = (name: keyof typeof form) => ({ required: name !== 'password', value: form[name], onChange: (event: { target: { value: string } }) => setForm({ ...form, [name]: event.target.value }) });

  if (!isCodeRight) {
    return (
      <EntryPage title={t.setupTitle} intro={t.codeIntro}>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void action.run(() => api.post('/setup/code', { code: form.code })).then((ok) => ok && setIsCodeRight(true));
          }}
        >
          <Field label={t.code}>{(props) => <TextInput {...props} {...bind('code')} autoFocus autoCapitalize="characters" placeholder="XXXX-XXXX" className="tracking-widest uppercase placeholder:tracking-widest" />}</Field>
          <Failure of={action.failure} />
          <Button type="submit" look="main" busy={action.busy} className="mt-2">
            {t.next}
          </Button>
        </form>
      </EntryPage>
    );
  }

  const finish = async () => {
    try {
      enter(await api.post<Me>('/setup', form));
    } catch (error) {
      // A restart makes a new code.
      if (error instanceof ApiFailure && error.error?.code === 'setup-code-wrong') setIsCodeRight(false);
      throw error;
    }
  };
  return (
    <EntryPage title="Jellyfin" intro={t.jellyfinIntro}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void action.run(finish);
        }}
      >
        <Field label={t.jellyfinUrl} hint={t.jellyfinUrlHint}>
          {(props) => <TextInput {...props} {...bind('jellyfinUrl')} autoFocus inputMode="url" />}
        </Field>
        <Field label={t.adminName}>{(props) => <TextInput {...props} {...bind('username')} autoComplete="username" />}</Field>
        <Field label={t.password}>{(props) => <TextInput {...props} {...bind('password')} type="password" autoComplete="current-password" />}</Field>
        <h2 className="mt-5 font-title text-3xl font-bold">TMDB</h2>
        <p className="-mt-2 mb-2 text-muted">{t.tmdbIntro}</p>
        <Field label={t.tmdbKey}>{(props) => <TextInput {...props} {...bind('tmdbKey')} type="password" autoComplete="off" />}</Field>
        <Failure of={action.failure} />
        <Button type="submit" look="main" busy={action.busy} className="mt-2">
          {t.finish}
        </Button>
      </form>
    </EntryPage>
  );
}
