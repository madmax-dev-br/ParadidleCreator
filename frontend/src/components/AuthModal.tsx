import React, { useState } from 'react';
import { Loader2, Mail, X } from 'lucide-react';
import {
  auth,
  createUserWithEmailAndPassword,
  googleProvider,
  signInWithEmailAndPassword,
  signInWithPopup,
  updateProfile,
} from '../firebase/config';

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  reason?: string;
}

function formatFirebaseAuthError(code: string): string {
  switch (code) {
    case 'auth/email-already-in-use':
      return 'Este e-mail já possui uma conta. Faça login.';
    case 'auth/invalid-email':
      return 'E-mail inválido.';
    case 'auth/weak-password':
      return 'A senha precisa ter pelo menos 6 caracteres.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'E-mail ou senha incorretos.';
    case 'auth/popup-closed-by-user':
      return 'Login com Google cancelado.';
    case 'auth/unauthorized-domain':
      return 'Domínio ainda não autorizado no Firebase Auth.';
    default:
      return `Erro de autenticação (${code || 'desconhecido'}).`;
  }
}

export const AuthModal: React.FC<AuthModalProps> = ({ isOpen, onClose, reason }) => {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleGoogle = async () => {
    setBusy(true);
    setError(null);
    try {
      await signInWithPopup(auth, googleProvider);
      onClose();
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      setError(formatFirebaseAuthError(code));
    } finally {
      setBusy(false);
    }
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === 'signup') {
        const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
        const nick = displayName.trim() || email.split('@')[0];
        if (nick) {
          await updateProfile(cred.user, { displayName: nick });
        }
      } else {
        await signInWithEmailAndPassword(auth, email.trim(), password);
      }
      onClose();
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      setError(formatFirebaseAuthError(code));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="w-full max-w-sm bg-[#111114] border border-white/[0.1] rounded-xl shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/[0.07]">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">
              {mode === 'login' ? 'Entrar no Paradiddle Studio' : 'Criar conta gratuita'}
            </h2>
            <p className="text-[11px] text-zinc-500 mt-0.5">
              {reason || 'Necessário apenas para publicar músicas na comunidade.'}
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.06]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {/* Google Sign-In */}
          <button
            type="button"
            onClick={handleGoogle}
            disabled={busy}
            className="w-full flex items-center justify-center gap-2.5 py-2.5 px-4 rounded-lg bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold transition disabled:opacity-40"
          >
            <svg width="16" height="16" viewBox="0 0 24 24">
              <path
                fill="#4285F4"
                d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
              />
              <path
                fill="#34A853"
                d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
              />
              <path
                fill="#FBBC05"
                d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
              />
              <path
                fill="#EA4335"
                d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
              />
            </svg>
            Continuar com Google
          </button>

          <div className="flex items-center gap-3 text-[10px] uppercase tracking-wider text-zinc-600">
            <div className="h-px flex-1 bg-white/[0.08]" />
            ou com e-mail
            <div className="h-px flex-1 bg-white/[0.08]" />
          </div>

          <form onSubmit={handleEmailSubmit} className="space-y-3">
            {mode === 'signup' && (
              <div>
                <label className="block text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                  Nome / Apelido do Charter
                </label>
                <input
                  required
                  maxLength={40}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Ex: MadMax Drums"
                  className="w-full px-3 py-2 rounded-md bg-[#09090b] border border-white/[0.09] text-xs text-zinc-100 focus:border-white/30 focus:outline-none"
                />
              </div>
            )}

            <div>
              <label className="block text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                E-mail
              </label>
              <input
                required
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="voce@exemplo.com"
                className="w-full px-3 py-2 rounded-md bg-[#09090b] border border-white/[0.09] text-xs text-zinc-100 focus:border-white/30 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-[10px] uppercase tracking-wider text-zinc-500 mb-1">
                Senha
              </label>
              <input
                required
                type="password"
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Mínimo 6 caracteres"
                className="w-full px-3 py-2 rounded-md bg-[#09090b] border border-white/[0.09] text-xs text-zinc-100 focus:border-white/30 focus:outline-none"
              />
            </div>

            {error && (
              <div className="rounded-md bg-rose-500/10 border border-rose-500/30 px-3 py-2 text-[11px] text-rose-300">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full flex items-center justify-center gap-2 py-2 rounded-lg bg-[#18181c] hover:bg-[#222228] border border-white/[0.12] text-zinc-100 text-xs font-semibold transition disabled:opacity-40"
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Mail className="w-3.5 h-3.5" />}
              {mode === 'login' ? 'Entrar com E-mail' : 'Criar Conta'}
            </button>
          </form>

          <div className="text-center text-[11px] text-zinc-500 pt-1">
            {mode === 'login' ? (
              <>
                Ainda não tem conta?{' '}
                <button
                  onClick={() => {
                    setMode('signup');
                    setError(null);
                  }}
                  className="text-zinc-200 hover:underline font-medium"
                >
                  Criar agora
                </button>
              </>
            ) : (
              <>
                Já tem conta?{' '}
                <button
                  onClick={() => {
                    setMode('login');
                    setError(null);
                  }}
                  className="text-zinc-200 hover:underline font-medium"
                >
                  Fazer login
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
