"use client";
import { useState, useEffect, useRef, useCallback } from 'react';
import CryptoJS from 'crypto-js';
import OTPVerification from './OTPVerification';
import ForgotPinModal from './ForgotPinModal';
import FaceBiometricScanner, {
  FaceMeshOverlay,
  FaceTrackInfo,
  assertRealWebcam,
  captureVerifiedPoseFrames,
} from './FaceScanner';
import {
  identifyFaceBiometrics,
  completeRecovery,
  registerFaceBiometrics,
  requestOtpByEmail,
  verifyOtpCode,
} from '@/lib/biometricsApi';
import { createRecoveryProof, unwrapRecoveryKey, wrapRecoveryKey } from '@/utils/cryptoService';

function getOrCreateDeviceId(): string {
  let currentDeviceId = localStorage.getItem('device_id');
  if (!currentDeviceId) {
    currentDeviceId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `device_${Math.random().toString(36).slice(2, 11)}`;
    localStorage.setItem('device_id', currentDeviceId);
  }
  return currentDeviceId;
}

export default function LoginScreen({ onUnlockSuccess }: { onUnlockSuccess: (key: string, token: string) => void }) {
  const [status, setStatus] = useState<string>('');
  const [modalError, setModalError] = useState<string>('');

  const [isRegisterCamOpen, setIsRegisterCamOpen] = useState(false);
  const [isRegisterScanning, setIsRegisterScanning] = useState(false);
  const [registerTrack, setRegisterTrack] = useState<FaceTrackInfo>({
    ok: false,
    label: 'Đang tìm khuôn mặt...',
    pose: 'unknown',
    noseX: 0,
    noseY: 0,
  });

  const [scanProgress, setScanProgress] = useState(0);
  const [poseStepLabel, setPoseStepLabel] = useState<string>('');

  const [isStealth, setIsStealth] = useState(true);
  const [tapCount, setTapCount] = useState(0);

  const [loginEmailInput, setLoginEmailInput] = useState('');
  const [isRequestingOtp, setIsRequestingOtp] = useState(false);
  const [showOtpModal, setShowOtpModal] = useState(false);
  const [pendingOtpChallenge, setPendingOtpChallenge] = useState('');

  const [showPinModal, setShowPinModal] = useState(false);
  const [recoveryPinInput, setRecoveryPinInput] = useState('');
  const [showRecoveryPinText, setShowRecoveryPinText] = useState(false);
  const [pinModalError, setPinModalError] = useState('');
  const [pendingEncryptedRecovery, setPendingEncryptedRecovery] = useState('');

  const [showEmailModal, setShowEmailModal] = useState(false);
  const [newVaultEmail, setNewVaultEmail] = useState('');
  const [newVaultPin, setNewVaultPin] = useState('');
  const [showNewPinText, setShowNewPinText] = useState(false);

  const [pendingKey, setPendingKey] = useState('');
  const [pendingWallet, setPendingWallet] = useState('');
  const [recoveryEmail, setRecoveryEmail] = useState('');
  const [recoverySessionToken, setRecoverySessionToken] = useState('');
  const [showForgotPin, setShowForgotPin] = useState(false);

  const emailInputRef = useRef<HTMLInputElement | null>(null);
  const stopLoginScannerRef = useRef<(() => void) | null>(null);
  const registerVideoRef = useRef<HTMLVideoElement | null>(null);
  const registerStreamRef = useRef<MediaStream | null>(null);
  const latestRegisterTrackRef = useRef<FaceTrackInfo>(registerTrack);

  const handleRegisterTrackChange = useCallback((info: FaceTrackInfo) => {
    latestRegisterTrackRef.current = info;
    setRegisterTrack(info);
  }, []);

  const stopRegisterStream = () => {
    if (registerStreamRef.current) {
      registerStreamRef.current.getTracks().forEach((t) => t.stop());
      registerStreamRef.current = null;
    }
    if (registerVideoRef.current) {
      registerVideoRef.current.srcObject = null;
    }
    setIsRegisterCamOpen(false);
  };

  useEffect(() => {
    return () => {
      stopLoginScannerRef.current?.();
      stopRegisterStream();
    };
  }, []);

  useEffect(() => {
    if (tapCount > 0 && isStealth) {
      const timer = setTimeout(() => setTapCount(0), 1000);
      return () => clearTimeout(timer);
    }
  }, [tapCount, isStealth]);

  useEffect(() => {
    if (!showEmailModal) {
      stopRegisterStream();
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { width: 640, height: 480, facingMode: 'user' },
          audio: false,
        });
        assertRealWebcam(stream);

        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        registerStreamRef.current = stream;
        if (registerVideoRef.current) {
          registerVideoRef.current.srcObject = stream;
          await registerVideoRef.current.play();
        }
        setIsRegisterCamOpen(true);
      } catch (err: unknown) {
        const msg =
          err instanceof Error && err.message.includes('camera ảo')
            ? err.message
            : "Không mở được camera. Vui lòng cấp quyền webcam trên trình duyệt.";
        setModalError(msg);
        setStatus(`❌ ${msg}`);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [showEmailModal]);

  const handleStealthTap = () => {
    setTapCount((prev) => {
      const newCount = prev + 1;
      if (newCount >= 3) {
        setIsStealth(false);
        return 0;
      }
      return newCount;
    });
  };

  const handleStartNewWallet = () => {
    const generatedKey =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `${crypto.randomUUID()}-${crypto.randomUUID()}`
        : `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;

    const walletAddress = CryptoJS.SHA256(generatedKey).toString();
    getOrCreateDeviceId();

    stopLoginScannerRef.current?.();
    setPendingKey(generatedKey);
    setPendingWallet(walletAddress);
    setNewVaultEmail('');
    setNewVaultPin('');
    setShowNewPinText(false);
    setModalError('');
    setShowEmailModal(true);
    setStatus("📷 Nhập Email, đặt Mã PIN riêng và hoàn thành 5 tư thế để tạo Két.");
  };

  const handleRequestEmailOtp = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const cleanEmail = loginEmailInput.trim().toLowerCase();

    if (!cleanEmail || !cleanEmail.includes('@')) {
      setStatus("❌ Vui lòng nhập địa chỉ Email đã đăng ký với két sắt.");
      return;
    }

    setIsRequestingOtp(true);
    setStatus("⏳ Đang kiểm tra Email và gửi mã OTP...");

    try {
      const data = await requestOtpByEmail(cleanEmail);
      setPendingWallet('');
      setPendingOtpChallenge(data.otp_challenge);
      setRecoveryEmail(cleanEmail);
      setShowOtpModal(true);
      setStatus("Nếu email được liên kết với két, mã xác minh sẽ được gửi đến hộp thư đó.");
    } catch (err: unknown) {
      setStatus(`❌ ${err instanceof Error ? err.message : "Không thể gửi mã OTP."}`);
    } finally {
      setIsRequestingOtp(false);
    }
  };

  const handleVerifyPersonalPin = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setPinModalError('');

    const cleanPin = recoveryPinInput.trim();
    const cleanEmail = recoveryEmail.trim().toLowerCase();

    if (!cleanPin) {
      setPinModalError("Vui lòng nhập Mã PIN riêng của bạn.");
      return;
    }

    try {
      const decryptedKey = await unwrapRecoveryKey(pendingEncryptedRecovery, cleanEmail, cleanPin);

      if (
        !decryptedKey ||
        CryptoJS.SHA256(decryptedKey).toString() !== pendingWallet
      ) {
        setPinModalError("Mã PIN riêng không chính xác! Vui lòng kiểm tra lại.");
        return;
      }

      setShowPinModal(false);
      setRecoveryPinInput('');
      setPendingEncryptedRecovery('');
      setStatus("✅ Xác thực Email OTP & Mã PIN riêng thành công! Đang mở két...");
      const proof = await createRecoveryProof(decryptedKey, pendingWallet, recoverySessionToken);
      const completed = await completeRecovery({ wallet_address: pendingWallet, recovery_token: recoverySessionToken, proof });
      executeFinalLogin(decryptedKey, pendingWallet, completed.session_token);
    } catch {
      setPinModalError("Mã PIN riêng không chính xác! Vui lòng thử lại.");
    }
  };

  const executeFinalLogin = (activeKey: string, walletAddress: string, sessionToken: string) => {
    getOrCreateDeviceId();
    localStorage.setItem('wallet_address', walletAddress);
    onUnlockSuccess(activeKey, sessionToken);
  };

  const submitNewVaultWithFace = async () => {
    setModalError('');
    const cleanEmail = newVaultEmail.trim().toLowerCase();
    const cleanPin = newVaultPin.trim();

    if (!cleanEmail || !cleanEmail.includes('@')) {
      const msg = "Vui lòng nhập một địa chỉ Email hợp lệ!";
      setModalError(msg);
      setStatus(`❌ ${msg}`);
      return;
    }

    if (cleanPin.length < 6) {
      const msg = "Vui lòng đặt Mã PIN riêng tối thiểu 6 ký tự hoặc chữ số!";
      setModalError(msg);
      setStatus(`❌ ${msg}`);
      return;
    }

    try {
      setIsRegisterScanning(true);

      const frames = await captureVerifiedPoseFrames(
        registerVideoRef.current,
        () => latestRegisterTrackRef.current,
        'register',
        ({ stepLabel, statusText, progress }) => {
          setPoseStepLabel(stepLabel);
          setScanProgress(progress);
          if (statusText) setStatus(statusText);
        }
      );

      const currentDeviceId = getOrCreateDeviceId();
      const encryptedRecovery = await wrapRecoveryKey(pendingKey, cleanEmail, cleanPin);

      const regResult = await registerFaceBiometrics({
        wallet_address: pendingWallet,
        frames_base64: frames,
        raw_master_key: pendingKey,
        recovery_email: cleanEmail,
        encrypted_key_recovery: encryptedRecovery,
        device_id: currentDeviceId,
      });

      const failedStatuses = ['error', 'spoof_detected', 'rejected', 'duplicate', 'failed'];
      if (
        regResult &&
        typeof regResult === 'object' &&
        'status' in regResult &&
        typeof regResult.status === 'string' &&
        failedStatuses.includes(regResult.status.toLowerCase())
      ) {
        const errMsg =
          (regResult as { message?: string; detail?: string }).message ||
          (regResult as { message?: string; detail?: string }).detail ||
          "Khuôn mặt hoặc Email này đã được đăng ký trên hệ thống!";
        setModalError(errMsg);
        setStatus(`❌ ${errMsg}`);
        return;
      }

      stopRegisterStream();
      setShowEmailModal(false);
      setNewVaultPin('');
      setModalError('');
      setStatus("✅ Tạo két & xác thực đầy đủ 5 tư thế thành công! Đang mở két...");
      executeFinalLogin(pendingKey, pendingWallet, regResult.session_token);
    } catch (err: unknown) {
      const rawMsg =
        err instanceof Error
          ? err.message
          : typeof err === 'object' && err !== null && 'detail' in err
          ? String((err as { detail: unknown }).detail)
          : 'Lỗi khi khởi tạo Két mới.';

      const displayMsg =
        /trùng|duplicate|already|exist|đã tồn tại|đã đăng ký|409/i.test(rawMsg)
          ? `Khuôn mặt hoặc Email bị trùng với tài khoản đã tồn tại (${rawMsg})`
          : rawMsg;

      setModalError(displayMsg);
      setStatus(`❌ ${displayMsg}`);
    } finally {
      setIsRegisterScanning(false);
      setPoseStepLabel('');
      setScanProgress(0);
    }
  };

  return (
    <>
      {isStealth && (
        <div
          onClick={handleStealthTap}
          className="fixed inset-0 z-[99999] bg-slate-100 cursor-default select-none flex items-center justify-center"
        >
          <img
            src="/stealth-bg.jpg"
            alt="Screensaver"
            className="w-full h-full object-cover transition-opacity duration-300"
            onError={(e) => {
              e.currentTarget.style.display = 'none';
              e.currentTarget.parentElement?.insertAdjacentHTML(
                'beforeend',
                '<div class="absolute inset-0 flex flex-col items-center justify-center text-slate-400 bg-slate-50"><svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline></svg><p class="mt-4 text-sm font-medium tracking-wide">Chưa tìm thấy ảnh ngụy trang<br/><span class="text-xs opacity-70">Thêm ảnh "stealth-bg.jpg" vào thư mục public</span></p></div>'
              );
            }}
          />
        </div>
      )}

      <div
        className={`fixed inset-0 w-full h-full bg-[#F8FAFC] font-sans overflow-y-auto overflow-x-hidden text-slate-800 transition-opacity duration-700 ${
          isStealth ? 'opacity-0 pointer-events-none' : 'opacity-100'
        }`}
      >
        <div className="min-h-full w-full flex items-center justify-center py-12">
          <div
            className="fixed inset-0 z-0 opacity-60 pointer-events-none"
            style={{
              backgroundImage: `linear-gradient(rgba(0, 0, 0, 0.04) 1px, transparent 1px), linear-gradient(90deg, rgba(0, 0, 0, 0.04) 1px, transparent 1px)`,
              backgroundSize: '40px 40px',
              backgroundPosition: 'center center',
            }}
          />

          <div className="fixed top-0 left-0 w-[800px] h-[600px] bg-cyan-300/20 blur-[150px] rounded-full pointer-events-none z-0 -translate-x-1/3 -translate-y-1/3" />
          <div className="fixed bottom-0 right-0 w-[600px] h-[600px] bg-purple-400/20 blur-[150px] rounded-full pointer-events-none z-0 translate-x-1/4 translate-y-1/4" />
          <div className="fixed top-0 left-0 w-full h-[3px] bg-gradient-to-r from-cyan-400 via-purple-400 to-transparent z-0" />

          <div className="w-[95%] max-w-[1320px] flex flex-col lg:flex-row items-center lg:items-stretch justify-center gap-12 lg:gap-0 relative z-10">
            {/* CỘT TRÁI: DÙNG CHUNG FaceBiometricScanner */}
            <div className="w-full lg:flex-1 flex flex-col justify-center px-4 lg:pr-14 relative">
              <div className="flex items-center gap-2 border border-cyan-200 text-cyan-700 rounded-full px-4 py-1.5 text-[10px] uppercase font-bold tracking-widest bg-cyan-50 w-fit mb-5 shadow-sm">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"
                  />
                </svg>
                END-TO-END ENCRYPTED VAULT
              </div>

              <h1 className="text-4xl lg:text-[52px] font-extrabold mb-3 leading-[1.1] tracking-tight text-slate-900 text-center lg:text-left">
                HỆ THỐNG
                <br />
                <span className="text-transparent bg-clip-text bg-gradient-to-r from-indigo-500 via-purple-500 to-cyan-500">
                  LƯU TRỮ ẢNH
                </span>
              </h1>
              <p className="text-slate-500 text-[15px] mb-8 text-center lg:text-left">
                Bảo mật sinh trắc học khuôn mặt đa tư thế kết hợp Email OTP & Mã PIN riêng dự phòng.
              </p>

              <div className="relative w-full max-w-[490px] mx-auto lg:mx-0 bg-white/90 border border-slate-200 rounded-2xl p-6 shadow-[0_20px_50px_rgba(0,0,0,0.05)] backdrop-blur-xl">
                <FaceBiometricScanner
                  autoStart={false}
                  stopRef={stopLoginScannerRef}
                  onStatusChange={setStatus}
                  onScanComplete={async ({ frames, nonce, flashData }, stopCamera) => {
                    const currentDeviceId = getOrCreateDeviceId();
                    stopCamera();
                    setStatus("⏳ Đang đối chiếu sinh trắc học 1:N...");

                    const result = await identifyFaceBiometrics({
                      frames_base64: frames,
                      nonce,
                      device_id: currentDeviceId,
                      wallet_address: null,
                      pre_flash_frame: flashData?.preFlash ?? null,
                      post_flash_frame: flashData?.postFlash ?? null,
                      flash_color: flashData?.chosen ?? null,
                    });

                    if (result.status === 'success' && result.master_key && result.wallet_address) {
                      setStatus("✅ Nhận diện chính chủ thành công! Đang mở két...");
                      executeFinalLogin(result.master_key, result.wallet_address, result.session_token || '');
                    } else if (result.status === 'otp_required' && result.wallet_address) {
                      setPendingWallet(result.wallet_address);
                      setRecoveryEmail(result.recovery_email || '');
                      setShowOtpModal(true);
                      setStatus(`🔐 ${result.message || 'Phát hiện thiết bị mới! Nhập mã OTP gửi về Email.'}`);
                    } else {
                      setStatus(
                        `❌ ${result.message || 'Khuôn mặt không khớp.'} Bạn có thể mở khóa bằng Email OTP ở cột bên phải.`
                      );
                    }
                  }}
                />

                <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => emailInputRef.current?.focus()}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-semibold text-slate-600 shadow-sm transition hover:border-purple-300 hover:text-purple-700"
                  >Email OTP dự phòng →</button>
                  <button
                    type="button"
                    onClick={() => setShowForgotPin(true)}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-semibold text-slate-600 shadow-sm transition hover:border-purple-300 hover:text-purple-700"
                  >Quên PIN khôi phục?</button>
                </div>
              </div>
            </div>

            <div className="hidden lg:flex flex-col items-center justify-center relative w-16 h-[500px] shrink-0">
              <div className="w-[1px] h-full bg-gradient-to-b from-transparent via-slate-200 to-transparent" />
              <div
                className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 bg-white border border-slate-200 px-2 py-3 rounded-md text-[10px] text-slate-400 font-bold tracking-widest leading-none rotate-180 shadow-sm"
                style={{ writingMode: 'vertical-rl' }}
              >
                HOẶC
              </div>
            </div>

            {/* CỘT PHẢI: TẠO VÍ MỚI & MỞ KHÓA DỰ PHÒNG QUA EMAIL OTP */}
            <div className="w-full lg:flex-1 flex flex-col justify-center px-4 lg:pl-14 gap-6 relative z-20">
              <div className="flex flex-col gap-3 max-w-[500px] w-full mx-auto lg:mx-0">
                <div
                  className="bg-white border border-slate-200 rounded-2xl p-5 flex items-center justify-between hover:border-purple-300 transition-colors group cursor-pointer shadow-sm hover:shadow-md"
                  onClick={handleStartNewWallet}
                >
                  <div className="flex items-center gap-5">
                    <div className="w-[50px] h-[50px] rounded-xl bg-purple-50 border border-purple-100 flex items-center justify-center transition-all group-hover:scale-105">
                      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#9333ea" strokeWidth="1.5">
                        <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
                        <polyline points="3.27 6.96 12 12.01 20.73 6.96" />
                        <line x1="12" y1="22.08" x2="12" y2="12" />
                      </svg>
                    </div>
                    <div>
                      <h3 className="text-[18px] font-bold text-slate-800 mb-1">Khởi tạo Ví Mới</h3>
                      <p className="text-[12px] text-slate-500">Đăng ký khuôn mặt (5 tư thế), Email & Mã PIN riêng</p>
                    </div>
                  </div>
                  <div className="w-10 h-10 rounded-full border border-slate-200 flex items-center justify-center bg-slate-50 group-hover:bg-purple-50 group-hover:border-purple-200 transition-all text-slate-400 group-hover:text-purple-600">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 12h14M12 5l7 7-7 7" />
                    </svg>
                  </div>
                </div>
              </div>

              <form
                onSubmit={handleRequestEmailOtp}
                className="w-full max-w-[500px] mx-auto lg:mx-0 bg-white/90 backdrop-blur-xl border border-slate-200 rounded-[24px] p-6 lg:p-8 shadow-xl relative"
              >
                <div className="flex items-center gap-2 text-slate-700 mb-3">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#9333ea" strokeWidth="2">
                    <rect x="2" y="4" width="20" height="16" rx="2" />
                    <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
                  </svg>
                  <span className="text-[13px] font-bold tracking-widest uppercase">
                    Mở khóa dự phòng bằng Email OTP + PIN
                  </span>
                </div>

                <p className="text-slate-500 text-xs mb-5 leading-relaxed">
                  Dùng khi camera hỏng hoặc thiếu sáng. Sau khi xác nhận mã OTP 6 số gửi về Email, bạn cần nhập thêm Mã PIN riêng để giải mã két.
                </p>

                <div className="mb-6">
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-2">
                    Email bảo mật của két sắt
                  </label>
                  <input
                    ref={emailInputRef}
                    type="email"
                    value={loginEmailInput}
                    onChange={(e) => setLoginEmailInput(e.target.value)}
                    placeholder="Nhập email đã đăng ký (vd: name@gmail.com)"
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-3.5 text-slate-800 text-sm font-medium outline-none focus:border-purple-500 focus:bg-white focus:ring-2 focus:ring-purple-500/20 transition-all"
                  />
                </div>

                <button
                  type="submit"
                  disabled={isRequestingOtp}
                  className="w-full flex items-center justify-center gap-2 py-4 bg-gradient-to-r from-purple-500 to-purple-600 hover:from-purple-600 hover:to-purple-700 rounded-xl text-white font-bold text-[14px] tracking-widest active:scale-[0.98] transition-all uppercase shadow-[0_8px_20px_rgba(168,85,247,0.25)] disabled:opacity-60"
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M22 2L11 13" />
                    <path d="M22 2l-7 20-4-9-9-4 20-7z" />
                  </svg>
                  {isRequestingOtp ? 'Đang gửi mã OTP...' : 'Gửi Mã OTP Xác Thực'}
                </button>
              </form>

              <p className="flex flex-col md:flex-row items-center justify-center gap-2 text-slate-400 text-[11px] mt-2 text-center pb-8 lg:pb-0">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#10B981" strokeWidth="2">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"
                  />
                </svg>
                Mã PIN riêng không bao giờ gửi lên máy chủ. Kẻ gian chiếm được Gmail vẫn không thể giải mã két.
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* MODAL TẠO KÉT MỚI */}
      {showEmailModal && (
        <div className="fixed inset-0 z-[100000] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl p-6 w-full max-w-lg shadow-2xl animate-in zoom-in-95 max-h-[95vh] overflow-y-auto">
            <h3 className="text-slate-800 font-bold mb-1.5 text-lg text-center">Tạo Két Mới</h3>
            <p className="text-slate-500 text-xs text-center mb-4">
              Nhập Email khôi phục, đặt Mã PIN riêng (chống lộ khi mất Gmail) và thực hiện đủ 5 tư thế.
            </p>

            <div className="space-y-3 mb-4">
              <input
                type="email"
                value={newVaultEmail}
                onChange={(e) => {
                  setNewVaultEmail(e.target.value);
                  if (modalError) setModalError('');
                }}
                placeholder="Email bảo mật (vd: myemail@gmail.com)"
                className="w-full bg-slate-50 border border-slate-300 rounded-xl px-4 py-2.5 text-sm text-slate-800 outline-none focus:border-purple-500 focus:ring-1 focus:ring-purple-500"
                autoFocus
              />

              <div className="relative">
                <input
                  type={showNewPinText ? 'text' : 'password'}
                  value={newVaultPin}
                  onChange={(e) => {
                    setNewVaultPin(e.target.value);
                    if (modalError) setModalError('');
                  }}
                  placeholder="Đặt Mã PIN riêng (tối thiểu 6 ký tự/số)"
                  className="w-full bg-slate-50 border border-slate-300 rounded-xl px-4 py-2.5 pr-16 text-sm text-slate-800 outline-none focus:border-purple-500 focus:ring-1 focus:ring-purple-500"
                />
                <button
                  type="button"
                  onClick={() => setShowNewPinText((v) => !v)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400 hover:text-purple-600"
                >
                  {showNewPinText ? 'Ẩn' : 'Hiện'}
                </button>
              </div>
            </div>

            <div className="relative w-full h-[260px] sm:h-[290px] bg-slate-900 rounded-xl overflow-hidden mb-3 border border-slate-300 flex items-center justify-center">
              <video
                ref={registerVideoRef}
                playsInline
                muted
                className={`w-full h-full object-cover -scale-x-100 ${isRegisterCamOpen ? 'block' : 'hidden'}`}
              />
              <FaceMeshOverlay
                videoRef={registerVideoRef}
                active={isRegisterCamOpen}
                isScanning={isRegisterScanning}
                onTrackChange={handleRegisterTrackChange}
              />
              {!isRegisterCamOpen && (
                <span className="text-xs text-slate-400">Đang khởi động camera...</span>
              )}
            </div>

            {isRegisterCamOpen && (
              <div
                className={`mb-3 text-center text-xs font-semibold px-3 py-1.5 rounded-lg border transition-colors ${
                  poseStepLabel
                    ? 'bg-cyan-50 text-cyan-800 border-cyan-200'
                    : registerTrack.ok
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : 'bg-amber-50 text-amber-700 border-amber-200'
                }`}
              >
                {poseStepLabel || registerTrack.label}
              </div>
            )}

            {modalError && (
              <div className="mb-4 px-4 py-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold leading-relaxed">
                ⚠️ {modalError}
              </div>
            )}

            <div className="flex justify-end gap-3">
              <button
                onClick={() => {
                  stopRegisterStream();
                  setShowEmailModal(false);
                  setNewVaultPin('');
                  setModalError('');
                  setStatus("Đã hủy tạo Két mới.");
                }}
                disabled={isRegisterScanning}
                className="px-5 py-2.5 text-slate-500 hover:bg-slate-100 rounded-xl transition-all font-semibold disabled:opacity-50"
              >
                Hủy
              </button>
              <button
                onClick={submitNewVaultWithFace}
                disabled={isRegisterScanning || !isRegisterCamOpen}
                className="px-5 py-2.5 bg-purple-600 hover:bg-purple-700 text-white rounded-xl transition-all font-bold shadow-lg disabled:opacity-60"
              >
                {isRegisterScanning ? `Đang quét ${scanProgress}%...` : 'Xác Nhận Tư Thế & Tạo Két'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showForgotPin && (
        <ForgotPinModal theme="light" onClose={() => setShowForgotPin(false)} onUnlocked={(key, token) => {
          setShowForgotPin(false);
          executeFinalLogin(key, CryptoJS.SHA256(key).toString(), token);
        }} />
      )}

      {/* MODAL NHẬP MÃ OTP 6 SỐ */}
      {showOtpModal && (
        <div className="fixed inset-0 z-[100000] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="relative">
            <button
              type="button"
              onClick={() => setShowOtpModal(false)}
              className="absolute -top-3 -right-3 z-10 w-8 h-8 rounded-full bg-white border border-slate-200 text-slate-500 hover:text-slate-800 shadow-md flex items-center justify-center font-bold text-sm"
              title="Đóng"
            >
              ✕
            </button>
            <OTPVerification
              userEmail={recoveryEmail || "email bảo mật của bạn"}
              onComplete={async (code: string) => {
                try {
                  const currentDeviceId = getOrCreateDeviceId();

                  const verifyData = await verifyOtpCode({
                    otp_challenge: pendingOtpChallenge,
                    otp_code: code,
                    new_device_id: currentDeviceId,
                  });

                  if (verifyData.requires_pin && verifyData.encrypted_key_recovery && verifyData.wallet_address && verifyData.recovery_token) {
                    setTimeout(() => {
                      setShowOtpModal(false);
                      setPendingWallet(verifyData.wallet_address!);
                      setPendingEncryptedRecovery(verifyData.encrypted_key_recovery!);
                      setRecoverySessionToken(verifyData.recovery_token!);
                      setRecoveryPinInput('');
                      setPinModalError('');
                      setShowPinModal(true);
                      setStatus("🔑 Nhập Mã PIN riêng của bạn để giải mã két sắt.");
                    }, 600);
                    return true;
                  }

                  setStatus("❌ Hồ sơ cũ cần xác thực Face ID để mở két.");
                  return false;
                } catch (err: unknown) {
                  setStatus(`❌ ${err instanceof Error ? err.message : "OTP không hợp lệ"}`);
                  return false;
                }
              }}
              onResend={() => {
                requestOtpByEmail(recoveryEmail)
                  .then((data) => { setPendingOtpChallenge(data.otp_challenge); setStatus("✅ Nếu email khớp két, mã xác minh mới sẽ được gửi."); })
                  .catch((err: unknown) =>
                    setStatus(`❌ ${err instanceof Error ? err.message : "Không gửi lại được OTP."}`)
                  );
              }}
            />
          </div>
        </div>
      )}

      {/* MODAL NHẬP MÃ PIN RIÊNG SAU KHI XÁC THỰC EMAIL OTP */}
      {showPinModal && (
        <div className="fixed inset-0 z-[100001] bg-black/65 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleVerifyPersonalPin}
            className="bg-white border-[4px] border-black rounded-none p-7 sm:p-9 w-full max-w-[560px] shadow-[12px_12px_0px_#3b82f6] animate-in zoom-in-95"
          >
            <div className="bg-black text-white px-4 py-3 -rotate-[1.5deg] mb-1.5 shadow-[4px_4px_0px_rgba(0,0,0,0.15)]">
              <p className="font-mono font-bold text-xs sm:text-sm uppercase tracking-wider leading-relaxed">
                XÁC THỰC BẢO MẬT: NHẬP MÃ PIN RIÊNG CỦA BẠN (ĐỂ GIẢI MÃ KÉT SAU OTP):
              </p>
            </div>

            <div className="relative">
              <input
                type={showRecoveryPinText ? 'text' : 'password'}
                value={recoveryPinInput}
                onChange={(e) => {
                  setRecoveryPinInput(e.target.value);
                  if (pinModalError) setPinModalError('');
                }}
                placeholder="••••••••"
                className="w-full bg-white border-[3px] border-black rounded-none px-4 py-3.5 pr-16 text-black font-mono font-bold text-base outline-none shadow-[6px_6px_0px_#000000] focus:bg-blue-50/30 transition-colors"
                autoFocus
              />
              <button
                type="button"
                onClick={() => setShowRecoveryPinText((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 font-mono text-xs font-extrabold uppercase text-black/60 hover:text-black px-1.5 py-1"
              >
                {showRecoveryPinText ? 'ẨN' : 'HIỆN'}
              </button>
            </div>

            {pinModalError && (
              <div className="mt-5 px-3.5 py-2.5 bg-rose-100 border-[2px] border-black text-rose-800 font-mono text-xs font-bold">
                [LỖI]: {pinModalError}
              </div>
            )}

            <div className="flex justify-end gap-4 mt-8">
              <button
                type="button"
                onClick={() => {
                  setShowPinModal(false);
                  setRecoveryPinInput('');
                  setPendingEncryptedRecovery('');
                  setPinModalError('');
                }}
                className="px-7 py-3 bg-white hover:bg-slate-100 text-black border-[3px] border-black rounded-none font-mono font-extrabold text-sm uppercase tracking-wider active:translate-x-[2px] active:translate-y-[2px] transition-transform"
              >
                HỦY
              </button>
              <button
                type="submit"
                className="px-7 py-3 bg-[#3b82f6] hover:bg-[#2563eb] text-white border-[3px] border-black rounded-none font-mono font-extrabold text-sm uppercase tracking-wider active:translate-x-[2px] active:translate-y-[2px] transition-transform"
              >
                XÁC NHẬN
              </button>
            </div>
          </form>
        </div>
      )}

      {status && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[110000] animate-in slide-in-from-bottom-4 fade-in max-w-[92vw]">
          <span
            className={`block text-[13px] font-medium px-6 py-3 rounded-xl border shadow-xl text-center ${
              status.includes('❌')
                ? 'text-rose-600 bg-white border-rose-200'
                : 'text-emerald-600 bg-white border-emerald-200'
            }`}
          >
            {status}
          </span>
        </div>
      )}

      <style
        dangerouslySetInnerHTML={{
          __html: `
        @keyframes scan-laser {
          0% { top: 0%; opacity: 0; }
          15% { opacity: 1; }
          85% { opacity: 1; }
          100% { top: 100%; opacity: 0; }
        }
        .scan-laser-line { animation: scan-laser 2.5s linear infinite; }
      `,
        }}
      />
    </>
  );
}
