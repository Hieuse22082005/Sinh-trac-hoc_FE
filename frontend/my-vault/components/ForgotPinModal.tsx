'use client';
import { useState } from 'react';
import CryptoJS from 'crypto-js';
import { wrapRecoveryKey } from '@/utils/cryptoService';
import { CircleHelp, X } from 'lucide-react';
import FaceBiometricScanner from './FaceScanner';
import { identifyFaceBiometrics, requestOtpByWallet, changeRecoveryPin, type IdentifyResponse } from '@/lib/biometricsApi';

interface Approval { wallet: string; key: string; faceToken: string; sessionToken: string; email: string; }
export default function ForgotPinModal({ onClose, onUnlocked, theme = 'dark' }: { onClose: () => void; onUnlocked: (key: string, token: string) => void; theme?: 'dark' | 'light' }) {
  const isDark = theme === 'dark';
  const [approval, setApproval] = useState<Approval | null>(null);
  const [otp, setOtp] = useState('');
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  async function resendOtp() {
    if (!approval || busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      await requestOtpByWallet(approval.wallet, approval.faceToken);
      setOtp('');
      setNotice('Đã gửi mã OTP mới. Mã trước đó không còn hiệu lực.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể gửi lại OTP.');
    } finally { setBusy(false); }
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!approval) return;
    if (!/^\d{6}$/.test(otp)) { setError('Nhập đủ 6 số OTP.'); return; }
    if (pin.trim().length < 6) { setError('PIN mới phải có ít nhất 6 ký tự.'); return; }
    if (pin.trim() !== confirmPin.trim()) { setError('PIN mới và xác nhận chưa trùng nhau.'); return; }
    setBusy(true); setError(''); setNotice('');
    try {
      const wrapped = await wrapRecoveryKey(approval.key, approval.email, pin.trim());
      await changeRecoveryPin({ wallet_address: approval.wallet, pin_change_token: approval.faceToken, otp_code: otp, new_encrypted_key_recovery: wrapped });
      onUnlocked(approval.key, approval.sessionToken);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể đặt lại PIN.');
    } finally { setBusy(false); }
  }

  const surface = isDark ? 'bg-[#0F1623] border-white/10 text-white' : 'bg-white border-slate-200 text-slate-900';
  const field = isDark ? 'border-white/10 bg-black/30 text-white placeholder:text-slate-500' : 'border-slate-200 bg-slate-50 text-slate-900 placeholder:text-slate-400';
  const primary = isDark ? 'bg-cyan-600 hover:bg-cyan-700' : 'bg-purple-600 hover:bg-purple-700';

  return <div className="fixed inset-0 z-[100000] flex items-center justify-center overflow-y-auto bg-black/70 p-4 backdrop-blur-md animate-in fade-in duration-200">
    <section className={`w-full max-w-[490px] max-h-[95vh] overflow-y-auto rounded-2xl border p-6 shadow-2xl ${surface}`}>
      <header className="mb-3 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-cyan-400/30 bg-cyan-500/15 text-cyan-500"><CircleHelp className="h-5 w-5" /></div>
          <div>
            <h2 className="text-base font-extrabold">Quên PIN khôi phục</h2>
            <p className={`text-[10px] font-bold uppercase tracking-wider ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>Face ID + Email OTP</p>
          </div>
        </div>
        <button type="button" disabled={busy} onClick={onClose} aria-label="Đóng" className="flex h-8 w-8 items-center justify-center rounded-full text-slate-400 transition hover:bg-black/5 hover:text-slate-700 disabled:opacity-50"><X className="h-4 w-4" /></button>
      </header>
      {!approval ? <>
        <p className={`mb-3 text-xs leading-relaxed ${isDark ? 'text-slate-300' : 'text-slate-600'}`}>Quét khuôn mặt và hoàn thành thử thách liveness. OTP chỉ được gửi tới email khôi phục đang lưu trong két.</p>
        <FaceBiometricScanner autoStart darkTheme={isDark} activeLabel="Quét khuôn mặt để đặt lại PIN"
          onError={setError}
          onScanComplete={async ({frames, nonce, flashData}, stopCamera) => {
            setBusy(true); setError(''); setNotice('');
            try {
              const face: IdentifyResponse = await identifyFaceBiometrics({frames_base64:frames,nonce,wallet_address:null,
                pre_flash_frame:flashData?.preFlash ?? null,post_flash_frame:flashData?.postFlash ?? null,flash_color:flashData?.chosen ?? null});
              if (face.status !== 'success' || !face.master_key || !face.wallet_address || !face.pin_change_token || !face.session_token) throw new Error(face.message || 'Không xác thực được khuôn mặt.');
              if (CryptoJS.SHA256(face.master_key).toString() !== face.wallet_address) throw new Error('Hồ sơ két không tương thích. Bản khôi phục không được thay đổi.');
              const otpResult = await requestOtpByWallet(face.wallet_address, face.pin_change_token);
              stopCamera();
              setApproval({wallet:face.wallet_address,key:face.master_key,faceToken:face.pin_change_token,sessionToken:face.session_token,email:otpResult.recovery_email});
            } catch(err) { setError(err instanceof Error ? err.message : 'Không xác thực được khuôn mặt.'); throw err; }
            finally { setBusy(false); }
          }} />
      </> : <form className="mt-4 space-y-3" onSubmit={save}>
        <div className={`rounded-xl border p-3 text-xs ${isDark ? 'border-emerald-800 bg-emerald-950/40 text-emerald-200' : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`}>OTP đã gửi tới <strong>{approval.email}</strong>.</div>
        <div className="flex justify-end"><button type="button" onClick={resendOtp} disabled={busy} className={`text-xs font-semibold underline disabled:opacity-50 ${isDark ? 'text-cyan-300' : 'text-purple-700'}`}>{busy ? 'Đang xử lý…' : 'Gửi lại OTP'}</button></div>
        <label className="block text-xs font-semibold">Mã OTP<input className={`mt-1 w-full rounded-xl border p-2.5 ${field}`} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={otp} onChange={e=>setOtp(e.target.value.replace(/\D/g,''))}/></label>
        <label className="block text-xs font-semibold">PIN mới<input className={`mt-1 w-full rounded-xl border p-2.5 ${field}`} type="password" autoComplete="new-password" value={pin} onChange={e=>setPin(e.target.value)}/></label>
        <label className="block text-xs font-semibold">Xác nhận PIN mới<input className={`mt-1 w-full rounded-xl border p-2.5 ${field}`} type="password" autoComplete="new-password" value={confirmPin} onChange={e=>setConfirmPin(e.target.value)}/></label>
        <button className={`w-full rounded-xl p-3 text-sm font-extrabold text-white shadow-lg transition disabled:opacity-50 ${primary}`} disabled={busy}>{busy ? 'Đang mã hóa và lưu…' : 'Đặt lại PIN'}</button>
      </form>}
      {notice && <p role="status" className={`mt-3 rounded-xl border p-3 text-xs ${isDark ? 'border-emerald-800 bg-emerald-950/40 text-emerald-200' : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`}>{notice}</p>}
      {error && <p role="alert" className="mt-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-500">{error}</p>}
    </section>
  </div>;
}
