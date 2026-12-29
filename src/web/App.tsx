import { Download, LogOut, Search, Settings as SettingsIcon, type LucideIcon } from 'lucide-react';
import { Link, NavLink, Route, Routes, ScrollRestoration, useNavigate } from 'react-router';
import { Logo } from './components/Logo.tsx';
import { buttonClass, cx, Failure, IconButton, Loading } from './components/ui.tsx';
import { usePageTitle } from './lib/hooks.ts';
import { setLang, useLang, useTexts } from './lib/i18n.ts';
import { useSession } from './lib/session.tsx';
import { Downloads } from './pages/Downloads.tsx';
import { Setup, SignIn } from './pages/Entry.tsx';
import { Home } from './pages/Home.tsx';
import { Releases } from './pages/Releases.tsx';
import { Settings } from './pages/Settings.tsx';
import { Title } from './pages/Title.tsx';

export function LanguageButton() {
  const t = useTexts();
  const lang = useLang();
  const other = lang === 'cs' ? 'en' : 'cs';
  return (
    <button type="button" title={t.language} aria-label={t.language} onClick={() => setLang(other)} className="size-10 rounded-full text-sm font-bold text-muted uppercase hover:bg-raised-hover hover:text-ink">
      {other}
    </button>
  );
}

function NavItem({ to, icon: Icon, label }: { to: string; icon: LucideIcon; label: string }) {
  return (
    <NavLink
      to={to}
      end
      className={({ isActive }) => cx('flex min-h-10 items-center gap-2 rounded-full px-3 font-semibold hover:bg-raised-hover hover:text-ink sm:px-4', isActive ? 'bg-raised text-ink' : 'text-muted')}
    >
      <Icon className="size-4.5" aria-hidden />
      <span className="max-sm:sr-only">{label}</span>
    </NavLink>
  );
}

function NotFound() {
  const t = useTexts();
  usePageTitle(t.notFound);
  return (
    <div className="flex flex-col items-start gap-5 py-16">
      <h1 className="font-title text-3xl font-bold">{t.notFound}</h1>
      <Link to="/" className={buttonClass('main')}>
        {t.backHome}
      </Link>
    </div>
  );
}

export function App() {
  const t = useTexts();
  const navigate = useNavigate();
  const { me, needsSetup, failure, refresh, signOut } = useSession();
  if (needsSetup) return <Setup />;
  if (me === null) return <SignIn />;
  if (me === undefined) return <div className="mx-auto max-w-md p-6">{failure ? <Failure of={failure} retry={() => void refresh()} /> : <Loading />}</div>;
  return (
    // The full width is for the picture behind a title.
    <div className="relative isolate">
      <div className="mx-auto flex min-h-dvh max-w-7xl flex-col px-4 sm:px-8">
        <header className="flex items-center gap-1 py-4 sm:gap-2">
          <Link to="/" className="mr-auto flex items-center gap-2.5 rounded-lg font-title text-xl font-bold">
            <Logo /> Stackr
          </Link>
          <nav className="flex gap-1">
            <NavItem to="/" icon={Search} label={t.home} />
            {me.isAdmin && <NavItem to="/downloads" icon={Download} label={t.downloads} />}
            {me.isAdmin && <NavItem to="/settings" icon={SettingsIcon} label={t.settings} />}
          </nav>
          <LanguageButton />
          <IconButton icon={LogOut} label={`${t.signOut} (${me.name})`} onClick={() => void signOut().then(() => navigate('/'), refresh)} />
        </header>
        <main className="flex-1">
          <Routes>
            <Route index element={<Home />} />
            <Route path="movie/:id" element={<Title kind="movie" />} />
            <Route path="tv/:id" element={<Title kind="tv" />} />
            {me.isAdmin && (
              <>
                <Route path="movie/:id/releases" element={<Releases kind="movie" />} />
                <Route path="tv/:id/releases" element={<Releases kind="tv" />} />
                <Route path="downloads" element={<Downloads />} />
                <Route path="settings" element={<Settings />} />
              </>
            )}
            <Route path="*" element={<NotFound />} />
          </Routes>
        </main>
        <footer className="mt-16 flex flex-wrap gap-x-4 gap-y-1 py-6 text-sm text-muted">
          <p className="mr-auto">{t.tmdbNotice}</p>
          <a href="https://github.com/lucieneth/stackr" target="_blank" rel="noreferrer" className="hover:underline">
            {t.sourceCode}
          </a>
          <a href="/licenses.txt" target="_blank" className="hover:underline">
            {t.licences}
          </a>
        </footer>
        <ScrollRestoration />
      </div>
    </div>
  );
}
