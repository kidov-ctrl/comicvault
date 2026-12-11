import React, { useState } from 'react';
import { FolderSearch, X } from 'lucide-react';

interface FolderSetupModalProps {
  defaultName: string;
  initialFolderId?: string;
  canClose: boolean;
  onConfirm: (folderNameOrId: string, isDirectId: boolean) => Promise<void>;
  onClose: () => void;
}

function extractFolderId(input: string): string {
  const trimmed = input.trim();
  const match = trimmed.match(/\/folders\/([a-zA-Z0-9_-]+)/);
  return match ? match[1] : trimmed;
}

export const FolderSetupModal: React.FC<FolderSetupModalProps> = ({
  defaultName,
  initialFolderId = '',
  canClose,
  onConfirm,
  onClose,
}) => {
  const [value, setValue] = useState(initialFolderId || defaultName);
  const [mode, setMode] = useState<'name' | 'id'>(initialFolderId ? 'id' : 'name');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!value.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const cleaned = mode === 'id' ? extractFolderId(value) : value.trim();
      await onConfirm(cleaned, mode === 'id');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível localizar a pasta.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 px-4 backdrop-blur-sm">
      <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900 p-6 shadow-2xl">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <FolderSearch className="h-5 w-5 text-red-500" />
            <h2 className="text-lg font-bold text-white">Pasta do Acervo no Drive</h2>
          </div>
          {canClose && (
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white"
            >
              <X className="h-5 w-5" />
            </button>
          )}
        </div>

        <p className="mb-4 text-xs leading-relaxed text-zinc-400">
          Informe o nome exato da pasta compartilhada (ex: <code className="text-zinc-200">MARVEL_COPIA</code>) ou cole o link/ID da pasta no Google Drive.
        </p>

        <div className="mb-4 flex gap-2 rounded-xl bg-zinc-950 p-1">
          <button
            type="button"
            onClick={() => {
              setMode('name');
              setValue(defaultName);
            }}
            className={`flex-1 rounded-lg py-1.5 text-xs font-medium transition ${
              mode === 'name' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Buscar por Nome
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('id');
              setValue(initialFolderId);
            }}
            className={`flex-1 rounded-lg py-1.5 text-xs font-medium transition ${
              mode === 'id' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Link ou ID da Pasta
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <input
            type="text"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={
              mode === 'name'
                ? 'MARVEL_COPIA'
                : 'https://drive.google.com/drive/folders/1AbC...'
            }
            className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3.5 py-2.5 text-sm text-zinc-100 placeholder-zinc-600 focus:border-red-500 focus:outline-none"
          />

          {error && (
            <p className="rounded-xl border border-red-500/40 bg-red-950/40 px-3 py-2 text-xs text-red-200">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-xl bg-red-600 py-2.5 text-sm font-semibold text-white transition hover:bg-red-500 disabled:opacity-50"
          >
            {loading ? 'Conectando à pasta...' : 'Confirmar Pasta'}
          </button>
        </form>
      </div>
    </div>
  );
};
