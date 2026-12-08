'use client';

import React, { useState } from 'react';
import CryptoJS from 'crypto-js';
import { unwrapRecoveryKey, wrapRecoveryKey } from '@/utils/cryptoService';
import { ShieldCheck, KeyRound, Mail, X, CheckCircle2 } from 'lucide-react';
import { requestOtpByWallet, changeRecoveryPin, fetchRecoveryEnvelope } from '@/lib/biometricsApi';

interface ChangePinModalProps {
  isOpen: boolean;
  onClose: () => void;
  masterKey: string;
  walletAddress: string;
  sessionToken: string;
  /** Trả về wallet và token challenge do backend cấp sau liveness thành công. */
  onVerifyFace1toN: () => Promise<{ walletAddress: string; pinChangeToken: string } | null>;
}

export default function ChangePinModal({
  isOpen,
  onClose,
  masterKey,
  walletAddress,
  sessionToken,
  onVerifyFace1toN,
}: ChangePinModalProps) {
  const [step, setStep] = useState<'FACE' | 'OTP_PIN' | 'DONE'>('FACE');
  const [recoveryEmail, setRecoveryEmail] = useState('');
  const [pinChangeToken, setPinChangeToken] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  if (!isOpen) return null;

  // Bước 1: Quét khuôn mặt 1:N + Liveness và kiểm tra đúng chủ két
  const handleFaceVerification = async () => {
    setError('');
    setLoading(true);
    try {
      const verified = await onVerifyFace1toN();
      if (!verified) {
        throw new Error('Xác thực khuôn mặt không thành công.');
      }
      if (verified.walletAddress !== walletAddress) {
        throw new Error('Khuôn mặt không khớp với chủ sở hữu két hiện tại!');
      }
      if (!verified.pinChangeToken) throw new Error('Thiếu challenge xác thực. Hãy quét lại khuôn mặt.');

      // Khớp mặt -> Tự động gửi OTP về Email bảo mật
      const otpRes = await requestOtpByWallet(walletAddress, verified.pinChangeToken);
      if (!otpRes.recovery_email) {
        throw new Error('Két này chưa liên kết Email bảo mật.');
      }

      setRecoveryEmail(otpRes.recovery_email);
      setPinChangeToken(verified.pinChangeToken);
      setStep('OTP_PIN');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Lỗi xác thực sinh trắc học.');
    } finally {
      setLoading(false);
    }
  };

  // Bước 2: Mã hóa lại Master Key bằng Email + PIN mới tại trình duyệt & lưu lên Server
  const handleConfirmChangePin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    const cleanPin = newPin.trim();
    const cleanCurrentPin = currentPin.trim();
    if (cleanCurrentPin.length < 6) {
      setError('Vui lòng nhập PIN hiện tại.');
      return;
    }
    if (cleanPin.length < 6) {
      setError('Mã PIN mới phải có ít nhất 6 ký tự.');
      return;
    }
    if (cleanPin !== confirmPin.trim()) {
      setError('Mã PIN xác nhận không khớp.');
      return;
    }
    if (otpCode.trim().length !== 6) {
      setError('Vui lòng nhập đủ 6 chữ số OTP.');
      return;
    }

    setLoading(true);
    try {
      const cleanEmail = recoveryEmail.trim().toLowerCase();
      const vault = await fetchRecoveryEnvelope(walletAddress, sessionToken);
      if (!vault.encrypted_key_recovery || !vault.recovery_email) {
        throw new Error('Không thể đọc bản khôi phục của két.');
      }
      const oldKey = await unwrapRecoveryKey(vault.encrypted_key_recovery, vault.recovery_email, cleanCurrentPin);
      if (!oldKey || CryptoJS.SHA256(oldKey).toString() !== walletAddress || oldKey !== masterKey) {
        throw new Error('PIN hiện tại không chính xác.');
      }
      // Bọc khóa tại Client -> Server tuyệt đối không biết PIN mới
      const newEncryptedRecovery = await wrapRecoveryKey(masterKey, cleanEmail, cleanPin);

      await changeRecoveryPin({
        wallet_address: walletAddress,
        pin_change_token: pinChangeToken,
        otp_code: otpCode.trim(),
        new_encrypted_key_recovery: newEncryptedRecovery,
      });

      setStep('DONE');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Không thể cập nhật mã PIN.');
    } finally {
      setLoading(false);
    }
  };

  const resetAndClose = () => {
    setStep('FACE');
    setOtpCode('');
    setPinChangeToken('');
    setCurrentPin('');
    setNewPin('');
    setConfirmPin('');
    setError('');
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 shadow-2xl">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-bold flex items-center gap-2 text-slate-900 dark:text-white">
            <KeyRound className="w-5 h-5 text-indigo-600" />
            Đổi Mã PIN Khôi Phục (2FA)
          </h3>
          <button onClick={resetAndClose} className="text-slate-400 hover:text-slate-600">
            <X className="w-5 h-5" />
          </button>
        </div>

        {error && (
          <div className="mb-4 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800 p-3 text-sm text-red-600 dark:text-red-400">
            {error}
          </div>
        )}

        {step === 'FACE' && (
          <div className="space-y-4">
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Để đảm bảo an toàn, bạn cần vượt qua <strong>2 bước xác thực</strong>: Quét khuôn mặt 3D và nhập mã OTP gửi về Email bảo mật.
            </p>
            <button
              onClick={handleFaceVerification}
              disabled={loading}
              className="w-full py-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold flex items-center justify-center gap-2 transition disabled:opacity-50"
            >
              <ShieldCheck className="w-5 h-5" />
              {loading ? 'Đang xác thực khuôn mặt...' : 'Bước 1: Quét khuôn mặt xác nhận'}
            </button>
          </div>
        )}

        {step === 'OTP_PIN' && (
          <form onSubmit={handleConfirmChangePin} className="space-y-4">
            <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 p-3 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
              <Mail className="w-4 h-4 shrink-0" />
              <span>Đã xác thực khuôn mặt! Mã OTP 6 số đã gửi tới <strong>{recoveryEmail}</strong>.</span>
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1 text-slate-700 dark:text-slate-300">
                Mã xác thực OTP (6 chữ số)
              </label>
              <input
                type="text"
                maxLength={6}
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, ''))}
                placeholder="Nhập 6 số OTP"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent text-center tracking-widest font-mono text-lg"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1 text-slate-700 dark:text-slate-300">PIN hiện tại</label>
              <input type="password" autoComplete="off" value={currentPin}
                onChange={(e) => setCurrentPin(e.target.value)} className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent" required />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1 text-slate-700 dark:text-slate-300">
                Mã PIN mới (tối thiểu 6 ký tự)
              </label>
              <input
                type="password"
                value={newPin}
                onChange={(e) => setNewPin(e.target.value)}
                placeholder="Nhập mã PIN mới"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1 text-slate-700 dark:text-slate-300">
                Xác nhận lại Mã PIN mới
              </label>
              <input
                type="password"
                value={confirmPin}
                onChange={(e) => setConfirmPin(e.target.value)}
                placeholder="Nhập lại mã PIN mới"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent"
                required
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold transition disabled:opacity-50"
            >
              {loading ? 'Đang mã hóa & lưu PIN...' : 'Xác nhận Đổi Mã PIN'}
            </button>
          </form>
        )}

        {step === 'DONE' && (
          <div className="text-center space-y-4 py-2">
            <CheckCircle2 className="w-12 h-12 text-emerald-500 mx-auto" />
            <p className="font-semibold text-slate-900 dark:text-white">
              Đổi Mã PIN thành công!
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Khóa khôi phục đã được mã hóa lại trên trình duyệt. Toàn bộ ảnh/video trong két vẫn giữ nguyên.
            </p>
            <button
              onClick={resetAndClose}
              className="w-full py-2.5 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 font-semibold"
            >
              Hoàn tất
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
