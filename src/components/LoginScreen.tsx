import React, { useState } from 'react';
import { BookMarked, KeyRound, ShieldCheck, Sparkles } from 'lucide-react';
import { getConfiguredClientId, setCustomClientId } from '../services/googleAuth';

interface LoginScreenProps {
  onLogin: () => Promise<void>;
  loading: boolean;
  error: string | null;
}

export const LoginScreen: React.FC<LoginScreenProps> = ({ onLogin, loading, error }) => {
  const [clientId, setClientId] = useState(() => getConfiguredClientId());
  const [showConfig, setShowConfig] = useState(() => !getConfiguredClientId());
  const [savedNotice, setSavedNotice] = useState(false);

  const handleSaveClientId = (e: React.FormEvent) => {
    e.preventDefault();
    setCustomClientId(clientId);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 2000);
  };

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-zinc-950 px-4 py-12 text-zinc-100">
      <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900/70 p-8 shadow-2xl backdrop-blur">
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-red-600 shadow-lg shadow-red-600/25">
            <BookMarked className="h-9 w-9 text-white" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-white">ComicVault</h1>
          <p className="mt-2 text-sm text-zinc-400">
            Seu acervo de quadrinhos no Google Drive com leitura fluida, capas em cache offline e progresso sincronizado.
          </p>
        </div>

        <div className="mb-6 space-y-2.5 rounded-xl border border-zinc-800/80 bg-zinc-950/60 p-4 text-xs text-zinc-400">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400" />
            <span>Acesso somente leitura à pasta compartilhada do acervo.</span>
          </div>
          <div className="flex items-center gap-2.5">
            <Sparkles className="h-4 w-4 shrink-0 text-red-400" />
            <span>Progresso salvo no seu próprio Google Drive (appDataFolder).</span>
          </div>
        </div>

        {error && (
          <div className="mb-4 rounded-xl border border-red-500/40 bg-red-950/40 px-4 py-3 text-xs text-red-200">
            {error}
          </div>
        )}

        <button
          type="button"
          onClick={onLogin}
          disabled={loading}
          className="flex w-full items-center justify-center gap-3 rounded-xl bg-white px-5 py-3.5 text-sm font-semibold text-zinc-900 shadow transition hover:bg-zinc-100 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60"
        >
          <svg className="h-5 w-5" viewBox="0 0 24 24" aria-hidden="true">
            <path
              fill="#4285F4"
              d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
            />
            <path
              fill="#34A853"
              d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
            />
            <path
              fill="#FBBC05"
              d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
            />
            <path
              fill="#EA4335"
              d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
            />
          </svg>
          {loading ? 'Conectando...' : 'Entrar com Google'}
        </button>

        <div className="mt-5 border-t border-zinc-800 pt-4">
          <button
            type="button"
            onClick={() => setShowConfig((v) => !v)}
            className="flex w-full items-center justify-center gap-1.5 text-xs text-zinc-500 transition hover:text-zinc-300"
          >
            <KeyRound className="h-3.5 w-3.5" />
            {showConfig ? 'Ocultar configuração de Client ID' : 'Configurar Google Client ID'}
          </button>

          {showConfig && (
            <form onSubmit={handleSaveClientId} className="mt-3 space-y-2">
              <label className="block text-[11px] text-zinc-400">
                OAuth2 Client ID (Google Cloud Console)
              </label>
              <input
                type="text"
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                placeholder="123456789-xxxx.apps.googleusercontent.com"
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 placeholder-zinc-600 focus:border-red-500 focus:outline-none"
              />
              <button
                type="submit"
                className="w-full rounded-lg bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-zinc-700"
              >
                {savedNotice ? 'Client ID salvo!' : 'Salvar Client ID'}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
