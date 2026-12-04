"use client";
import { useState, useEffect, useRef, useCallback } from 'react';
import CryptoJS from 'crypto-js';
import { FilesetResolver, FaceLandmarker } from '@mediapipe/tasks-vision';
import OTPVerification from './OTPVerification';
import {
  fetchBiometricNonce,
  identifyFaceBiometrics,
  registerFaceBiometrics,
  requestOtpByEmail,
  verifyOtpCode,
  stripBase64Prefix,
} from '@/lib/biometricsApi';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';

/** Bảng cấu hình ngưỡng đầu vào (chỉnh trực tiếp các thông số tại đây) */
const POSE_THRESHOLDS = {
  minFaceRatio: 0.30,
  maxFaceRatio: 0.62,
  centerMin: 0.40,
  centerMax: 0.60,
  leftMin: 0.65,
  rightMax: 0.35,
  upMaxRatio: 0.35,
  downMinRatio: 0.65,
  smileMinBlend: 0.45,
  smileMinMouthRatio: 0.46,
  mouthOpenMinBlend: 0.45,
  mouthOpenMinRatio: 0.24,
  streakNeeded: 3,
};

export type PoseDirection =
  | 'center'
  | 'left'
  | 'right'
  | 'up'
  | 'down'
  | 'smile'
  | 'mouthOpen'
  | 'unknown';

export interface FaceTrackInfo {
  ok: boolean;
  label: string;
  pose: PoseDirection;
  noseX: number;
  noseY: number;
}

const CHALLENGE_POOL: { requiredPose: PoseDirection; instruction: string }[] = [
  { requiredPose: 'left', instruction: 'Hãy QUAY MẶT SANG TRÁI' },
  { requiredPose: 'right', instruction: 'Hãy QUAY MẶT SANG PHẢI' },
  { requiredPose: 'up', instruction: 'Hãy NGƯỚC NHÌN LÊN TRÊN' },
  { requiredPose: 'down', instruction: 'Hãy CÚI NHÌN XUỐNG DƯỚI' },
  { requiredPose: 'smile', instruction: 'Hãy MỈM CƯỜI nhẹ' },
];

const HEAD_POSE_POOL: { requiredPose: PoseDirection; instruction: string }[] = [
  { requiredPose: 'left', instruction: 'Hãy QUAY MẶT SANG TRÁI' },
  { requiredPose: 'right', instruction: 'Hãy QUAY MẶT SANG PHẢI' },
  { requiredPose: 'up', instruction: 'Hãy NGƯỚC NHÌN LÊN TRÊN' },
  { requiredPose: 'down', instruction: 'Hãy CÚI NHÌN XUỐNG DƯỚI' },
];

const EXPRESSION_POOL: { requiredPose: PoseDirection; instruction: string }[] = [
  { requiredPose: 'smile', instruction: 'Hãy MỈM CƯỜI nhẹ' },
  { requiredPose: 'mouthOpen', instruction: 'Hãy HÁ MIỆNG nhẹ' },
];

/** Dùng cho ĐĂNG KÝ: thực hiện đầy đủ toàn bộ 5 tư thế/biểu cảm */
function buildFullRegistrationChallenges() {
  const total = CHALLENGE_POOL.length;
  return CHALLENGE_POOL.map((item, idx) => ({
    ...item,
    instruction: `Bước ${idx + 1}/${total}: ${item.instruction}`,
    shots: 2,
    streakNeeded: POSE_THRESHOLDS.streakNeeded,
  }));
}

/** Dùng cho ĐĂNG NHẬP: luôn ép buộc 2 góc quay đầu + 1 biểu cảm cơ mặt, rồi trộn ngẫu nhiên thứ tự */
function pickRandomLoginChallenges() {
  const pickedHead = [...HEAD_POSE_POOL].sort(() => Math.random() - 0.5).slice(0, 2);
  const pickedExpr = [...EXPRESSION_POOL].sort(() => Math.random() - 0.5).slice(0, 1);
  const combined = [...pickedHead, ...pickedExpr].sort(() => Math.random() - 0.5);

  return combined.map((item, idx) => ({
    ...item,
    instruction: `Bước ${idx + 1}/${combined.length}: ${item.instruction}`,
    shots: 2,
    streakNeeded: POSE_THRESHOLDS.streakNeeded,
  }));
}

const VIRTUAL_CAM_REGEX =
  /obs|virtual|manycam|snap camera|droidcam|iriun|epoccam|splitcam|xsplit|youcam/i;

function assertRealWebcam(stream: MediaStream) {
  const videoTrack = stream.getVideoTracks()[0];
  if (!videoTrack) {
    throw new Error("Không tìm thấy luồng hình ảnh từ camera.");
  }
  if (VIRTUAL_CAM_REGEX.test(videoTrack.label || "")) {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error(
      `Phát hiện camera ảo (${videoTrack.label}). Hệ thống chỉ chấp nhận webcam vật lý trực tiếp!`
    );
  }
}

let landmarkerPromise: Promise<FaceLandmarker | null> | null = null;

async function getFaceLandmarker(): Promise<FaceLandmarker | null> {
  if (!landmarkerPromise) {
    landmarkerPromise = (async () => {
      const origError = console.error;
      console.error = (...args: unknown[]) => {
        if (typeof args[0] === 'string' && args[0].startsWith('INFO:')) {
          console.info(...args);
          return;
        }
        origError.apply(console, args);
      };

      try {
        const vision = await FilesetResolver.forVisionTasks(
          'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm'
        );
        return await FaceLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: '/models/face_landmarker.task',
            delegate: 'GPU',
          },
          runningMode: 'VIDEO',
          numFaces: 1,
          outputFaceBlendshapes: true,
          outputFacialTransformationMatrixes: true,
        });
      } catch {
        return null;
      } finally {
        console.error = origError;
      }
    })();
  }
  return landmarkerPromise;
}

/** Định vị 478 điểm landmark khuôn mặt & phân tích Trái / Phải / Lên / Xuống / Mỉm cười / Há miệng */
function FaceMeshOverlay({
  videoRef,
  active,
  isScanning,
  onTrackChange,
}: {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  active: boolean;
  isScanning: boolean;
  onTrackChange?: (info: FaceTrackInfo) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!active) return;

    let animId = 0;
    let cancelled = false;
    let lastVideoTime = -1;
    let lastKey = '';

    const reportTrack = (info: FaceTrackInfo) => {
      const key = `${info.ok ? '1' : '0'}:${info.pose}:${info.label}`;
      if (key !== lastKey) {
        lastKey = key;
        onTrackChange?.(info);
      }
    };

    const renderLoop = async () => {
      if (cancelled) return;

      const video = videoRef.current;
      const canvas = canvasRef.current;
      const landmarker = await getFaceLandmarker();

      if (video && canvas && video.readyState >= 2 && video.videoWidth > 0) {
        if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
        }

        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.clearRect(0, 0, canvas.width, canvas.height);

          if (landmarker && video.currentTime !== lastVideoTime) {
            lastVideoTime = video.currentTime;
            const nowMs = performance.now();

            const origError = console.error;
            console.error = (...args: unknown[]) => {
              if (typeof args[0] === 'string' && args[0].startsWith('INFO:')) {
                console.info(...args);
                return;
              }
              origError.apply(console, args);
            };

            let result;
            try {
              result = landmarker.detectForVideo(video, nowMs);
            } finally {
              console.error = origError;
            }

            const lm = result.faceLandmarks?.[0];

            if (lm && lm.length >= 468) {
              const w = canvas.width;
              const h = canvas.height;

              let minX = 1, maxX = 0, minY = 1, maxY = 0;
              for (const pt of lm) {
                if (pt.x < minX) minX = pt.x;
                if (pt.x > maxX) maxX = pt.x;
                if (pt.y < minY) minY = pt.y;
                if (pt.y > maxY) maxY = pt.y;
              }

              const x1 = minX * w;
              const x2 = maxX * w;
              const y1 = minY * h;
              const y2 = maxY * h;
              const fw = Math.max(1, x2 - x1);
              const fh = Math.max(1, y2 - y1);

              const faceRatio = fw / w;
              const isTooFar = faceRatio < POSE_THRESHOLDS.minFaceRatio;
              const isTooClose = faceRatio > POSE_THRESHOLDS.maxFaceRatio;
              const distanceOk = !isTooFar && !isTooClose;

              const leftEye = lm[468] || lm[33];
              const rightEye = lm[473] || lm[263];
              const noseTip = lm[1];
              const upperLip = lm[13];
              const lowerLip = lm[14];
              const leftMouth = lm[61];
              const rightMouth = lm[291];
              const leftCheek = lm[234];
              const rightCheek = lm[454];

              const lx = leftEye.x * w;
              const ly = leftEye.y * h;
              const rx = rightEye.x * w;
              const ry = rightEye.y * h;
              const nx = noseTip.x * w;
              const ny = noseTip.y * h;

              const eyeSpan = Math.max(1e-5, rightEye.x - leftEye.x);
              const noseRatio = (noseTip.x - leftEye.x) / eyeSpan;

              const eyeMidY = (leftEye.y + rightEye.y) / 2;
              const mouthMidY = (upperLip.y + lowerLip.y) / 2;
              const eyeToMouthY = Math.max(1e-5, mouthMidY - eyeMidY);
              const pitchRatio = (noseTip.y - eyeMidY) / eyeToMouthY;

              const categories = result.faceBlendshapes?.[0]?.categories || [];
              const smileL = categories.find((c) => c.categoryName === 'mouthSmileLeft')?.score ?? 0;
              const smileR = categories.find((c) => c.categoryName === 'mouthSmileRight')?.score ?? 0;
              const smileBlend = (smileL + smileR) / 2;

              const mouthWidth = Math.hypot(rightMouth.x - leftMouth.x, rightMouth.y - leftMouth.y);
              const cheekWidth = Math.max(1e-5, Math.hypot(rightCheek.x - leftCheek.x, rightCheek.y - leftCheek.y));
              const mouthRatio = mouthWidth / cheekWidth;
              const isSmiling =
                smileBlend >= POSE_THRESHOLDS.smileMinBlend ||
                mouthRatio >= POSE_THRESHOLDS.smileMinMouthRatio;

              const jawOpen = categories.find((c) => c.categoryName === 'jawOpen')?.score ?? 0;
              const lipGap = Math.hypot(lowerLip.x - upperLip.x, lowerLip.y - upperLip.y);
              const lipOpenRatio = lipGap / eyeToMouthY;
              const isMouthOpen =
                jawOpen >= POSE_THRESHOLDS.mouthOpenMinBlend ||
                lipOpenRatio >= POSE_THRESHOLDS.mouthOpenMinRatio;

              let pose: PoseDirection = 'unknown';
              let poseText = 'Đang nhận diện tư thế...';

              if (noseRatio > POSE_THRESHOLDS.leftMin) {
                pose = 'left';
                poseText = 'Đang quay mặt sang TRÁI';
              } else if (noseRatio < POSE_THRESHOLDS.rightMax) {
                pose = 'right';
                poseText = 'Đang quay mặt sang PHẢI';
              } else if (pitchRatio < POSE_THRESHOLDS.upMaxRatio) {
                pose = 'up';
                poseText = 'Đang ngước nhìn LÊN TRÊN';
              } else if (pitchRatio > POSE_THRESHOLDS.downMinRatio) {
                pose = 'down';
                poseText = 'Đang cúi nhìn XUỐNG DƯỚI';
              } else if (isSmiling) {
                pose = 'smile';
                poseText = 'Đang MỈM CƯỜI';
              } else if (isMouthOpen) {
                pose = 'mouthOpen';
                poseText = 'Đang HÁ MIỆNG';
              } else if (noseRatio >= POSE_THRESHOLDS.centerMin && noseRatio <= POSE_THRESHOLDS.centerMax) {
                pose = 'center';
                poseText = 'Đang nhìn thẳng';
              } else {
                pose = 'unknown';
                poseText = 'Thực hiện rõ động tác yêu cầu...';
              }

              const pctNow = Math.round(faceRatio * 100);
              const pctMin = Math.round(POSE_THRESHOLDS.minFaceRatio * 100);
              const pctMax = Math.round(POSE_THRESHOLDS.maxFaceRatio * 100);

              const distText = isTooFar
                ? `Quá xa (${pctNow}% / cần ≥${pctMin}%) — Lại gần cam hơn`
                : isTooClose
                ? `Quá gần (${pctNow}% / tối đa ${pctMax}%) — Lùi ra chút`
                : `Khoảng cách chuẩn (${pctNow}%)`;

              reportTrack({
                ok: distanceOk,
                label: `${distText} • ${poseText}`,
                pose,
                noseX: noseTip.x,
                noseY: noseTip.y,
              });

              ctx.strokeStyle = isScanning ? '#10b981' : distanceOk ? '#22d3ee' : '#f59e0b';
              ctx.lineWidth = 2;
              ctx.strokeRect(x1, y1, fw, fh);

              ctx.fillStyle = 'rgba(253, 224, 71, 0.75)';
              for (let i = 0; i < lm.length; i++) {
                const p = lm[i];
                ctx.beginPath();
                ctx.arc(p.x * w, p.y * h, 1.3, 0, Math.PI * 2);
                ctx.fill();
              }

              ctx.fillStyle = '#ef4444';
              ctx.beginPath();
              ctx.arc(lx, ly, 4, 0, Math.PI * 2);
              ctx.arc(rx, ry, 4, 0, Math.PI * 2);
              ctx.fill();

              ctx.fillStyle = '#22d3ee';
              ctx.beginPath();
              ctx.arc(nx, ny, 4, 0, Math.PI * 2);
              ctx.fill();
            } else {
              reportTrack({
                ok: false,
                label: 'Đang tìm khuôn mặt...',
                pose: 'unknown',
                noseX: 0,
                noseY: 0,
              });
            }
          } else if (!landmarker) {
            reportTrack({
              ok: false,
              label: 'Chưa tải model FaceLandmarker (/models/face_landmarker.task)',
              pose: 'unknown',
              noseX: 0,
              noseY: 0,
            });
          }
        }
      }

      animId = requestAnimationFrame(renderLoop);
    };

    animId = requestAnimationFrame(renderLoop);
    return () => {
      cancelled = true;
      cancelAnimationFrame(animId);
    };
  }, [active, videoRef, isScanning, onTrackChange]);

  if (!active) return null;

  return (
    <canvas
      ref={canvasRef}
      className="absolute inset-0 w-full h-full object-cover -scale-x-100 pointer-events-none z-10"
    />
  );
}

export default function LoginScreen({ onUnlockSuccess }: { onUnlockSuccess: (key: string) => void }) {
  const [status, setStatus] = useState<string>('');
  const [modalError, setModalError] = useState<string>('');
  const [flashColor, setFlashColor] = useState<string | null>(null);

  const [isLoginCamOpen, setIsLoginCamOpen] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [loginTrack, setLoginTrack] = useState<FaceTrackInfo>({
    ok: false,
    label: 'Đang tìm khuôn mặt...',
    pose: 'unknown',
    noseX: 0,
    noseY: 0,
  });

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

  // State cho luồng OTP + Mã PIN riêng dự phòng
  const [loginEmailInput, setLoginEmailInput] = useState('');
  const [isRequestingOtp, setIsRequestingOtp] = useState(false);
  const [showOtpModal, setShowOtpModal] = useState(false);

  const [showPinModal, setShowPinModal] = useState(false);
  const [recoveryPinInput, setRecoveryPinInput] = useState('');
  const [showRecoveryPinText, setShowRecoveryPinText] = useState(false);
  const [pinModalError, setPinModalError] = useState('');
  const [pendingEncryptedRecovery, setPendingEncryptedRecovery] = useState('');

  // State cho Modal tạo két mới
  const [showEmailModal, setShowEmailModal] = useState(false);
  const [newVaultEmail, setNewVaultEmail] = useState('');
  const [newVaultPin, setNewVaultPin] = useState('');
  const [showNewPinText, setShowNewPinText] = useState(false);

  const [pendingKey, setPendingKey] = useState('');
  const [pendingWallet, setPendingWallet] = useState('');
  const [recoveryEmail, setRecoveryEmail] = useState('');

  const emailInputRef = useRef<HTMLInputElement | null>(null);
  const loginVideoRef = useRef<HTMLVideoElement | null>(null);
  const loginStreamRef = useRef<MediaStream | null>(null);
  const registerVideoRef = useRef<HTMLVideoElement | null>(null);
  const registerStreamRef = useRef<MediaStream | null>(null);

  const latestLoginTrackRef = useRef<FaceTrackInfo>(loginTrack);
  const latestRegisterTrackRef = useRef<FaceTrackInfo>(registerTrack);

  const handleLoginTrackChange = useCallback((info: FaceTrackInfo) => {
    latestLoginTrackRef.current = info;
    setLoginTrack(info);
  }, []);

  const handleRegisterTrackChange = useCallback((info: FaceTrackInfo) => {
    latestRegisterTrackRef.current = info;
    setRegisterTrack(info);
  }, []);

  const stopStream = (
    streamRef: React.MutableRefObject<MediaStream | null>,
    videoRef: React.RefObject<HTMLVideoElement | null>,
    setOpen: (v: boolean) => void
  ) => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setOpen(false);
  };

  useEffect(() => {
    return () => {
      stopStream(loginStreamRef, loginVideoRef, setIsLoginCamOpen);
      stopStream(registerStreamRef, registerVideoRef, setIsRegisterCamOpen);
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
      stopStream(registerStreamRef, registerVideoRef, setIsRegisterCamOpen);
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

  const captureVerifiedPoseFrames = async (
    videoEl: HTMLVideoElement | null,
    getTrack: () => FaceTrackInfo,
    mode: 'register' | 'login'
  ): Promise<string[]> => {
    if (!videoEl || videoEl.readyState < 2 || videoEl.videoWidth === 0) {
      throw new Error("Camera chưa sẵn sàng hình ảnh, hãy đợi 1 giây rồi thử lại.");
    }

    const canvas = document.createElement('canvas');
    canvas.width = videoEl.videoWidth;
    canvas.height = videoEl.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error("Không khởi tạo được bộ đệm ảnh.");

    const steps =
      mode === 'register' ? buildFullRegistrationChallenges() : pickRandomLoginChallenges();
    const frames: string[] = [];
    const totalShots = steps.reduce((a, b) => a + b.shots, 0);
    const maxWaitMs = 15000;
    const capturedAnchors: { x: number; y: number }[] = [];

    for (let sIdx = 0; sIdx < steps.length; sIdx++) {
      const step = steps[sIdx];
      let streak = 0;
      let verified = false;
      const startTime = Date.now();

      while (Date.now() - startTime < maxWaitMs) {
        const cur = getTrack();
        const matched = cur.ok && cur.pose === step.requiredPose;

        if (matched) {
          streak++;
          setPoseStepLabel(`${step.instruction} (${streak}/${step.streakNeeded})`);
          setStatus(`⏳ Đã nhận đúng động tác, giữ nhẹ (${streak}/${step.streakNeeded})...`);
          if (streak >= step.streakNeeded) {
            verified = true;
            capturedAnchors.push({ x: cur.noseX, y: cur.noseY });
            break;
          }
        } else {
          streak = 0;
          setPoseStepLabel(`${step.instruction}`);
          setStatus(`👀 ${step.instruction} (${cur.label})`);
        }

        await new Promise((r) => setTimeout(r, 110));
      }

      if (!verified) {
        throw new Error(`Hết thời gian cho "${step.instruction}". Vui lòng đứng đúng khoảng cách và làm rõ động tác.`);
      }

      for (let i = 0; i < step.shots; i++) {
        ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
        frames.push(stripBase64Prefix(canvas.toDataURL('image/jpeg', 0.94)));
        setScanProgress(Math.round((frames.length / totalShots) * 100));
        await new Promise((r) => setTimeout(r, 140));
      }
    }

    if (capturedAnchors.length >= 2) {
      let totalMove = 0;
      for (let i = 1; i < capturedAnchors.length; i++) {
        totalMove += Math.hypot(
          capturedAnchors[i].x - capturedAnchors[i - 1].x,
          capturedAnchors[i].y - capturedAnchors[i - 1].y
        );
      }
      if (totalMove < 0.035) {
        throw new Error("Phát hiện khuôn mặt không có chuyển động tự nhiên. Vui lòng cử động đầu/biểu cảm thật.");
      }
    }

    setPoseStepLabel('');
    setScanProgress(0);
    return frames;
  };

  const captureFlashPair = async (videoEl: HTMLVideoElement | null) => {
    if (!videoEl || videoEl.readyState < 2 || videoEl.videoWidth === 0) return null;
    const canvas = document.createElement('canvas');
    canvas.width = videoEl.videoWidth;
    canvas.height = videoEl.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const colors = ['#0055ff', '#ff1e56', '#00e676'];
    const chosen = colors[Math.floor(Math.random() * colors.length)];

    ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
    const preFlash = stripBase64Prefix(canvas.toDataURL('image/jpeg', 0.9));

    setFlashColor(chosen);
    await new Promise((r) => setTimeout(r, 320));

    ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
    const postFlash = stripBase64Prefix(canvas.toDataURL('image/jpeg', 0.9));
    setFlashColor(null);

    return { preFlash, postFlash, chosen };
  };

  const handleStartNewWallet = () => {
    const generatedKey =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `${crypto.randomUUID()}-${crypto.randomUUID()}`
        : `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;

    const walletAddress = CryptoJS.SHA256(generatedKey).toString();

    let currentDeviceId = localStorage.getItem('device_id');
    if (!currentDeviceId) {
      currentDeviceId = `device_${Math.random().toString(36).substr(2, 9)}`;
      localStorage.setItem('device_id', currentDeviceId);
    }

    stopStream(loginStreamRef, loginVideoRef, setIsLoginCamOpen);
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
      setPendingWallet(data.wallet_address);
      setRecoveryEmail(data.recovery_email || cleanEmail);
      setShowOtpModal(true);
      setStatus("✅ Đã gửi mã OTP 6 số đến email của bạn.");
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
      const bytes = CryptoJS.AES.decrypt(
        pendingEncryptedRecovery,
        `${cleanEmail}:${cleanPin}`
      );
      const decryptedKey = bytes.toString(CryptoJS.enc.Utf8);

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
      await executeFinalLogin(decryptedKey, pendingWallet);
    } catch {
      setPinModalError("Mã PIN riêng không chính xác! Vui lòng thử lại.");
    }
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
        'register'
      );

      let currentDeviceId = localStorage.getItem('device_id');
      if (!currentDeviceId) {
        currentDeviceId = `device_${Math.random().toString(36).substr(2, 9)}`;
        localStorage.setItem('device_id', currentDeviceId);
      }

      // Mã hóa Zero-Knowledge ngay trên trình duyệt bằng Email + Mã PIN riêng (server không giữ PIN)
      const encryptedRecovery = CryptoJS.AES.encrypt(
        pendingKey,
        `${cleanEmail}:${cleanPin}`
      ).toString();

      const regResult = await registerFaceBiometrics({
        wallet_address: pendingWallet,
        frames_base64: frames,
        raw_master_key: pendingKey,
        recovery_email: cleanEmail,
        encrypted_key_recovery: encryptedRecovery,
        device_id: currentDeviceId,
      });

      if (
        regResult &&
        typeof regResult === 'object' &&
        'status' in regResult &&
        regResult.status !== 'success'
      ) {
        const errMsg =
          (regResult as { message?: string; detail?: string }).message ||
          (regResult as { message?: string; detail?: string }).detail ||
          "Khuôn mặt hoặc Email này đã được đăng ký trên hệ thống!";
        setModalError(errMsg);
        setStatus(`❌ ${errMsg}`);
        return;
      }

      stopStream(registerStreamRef, registerVideoRef, setIsRegisterCamOpen);
      setShowEmailModal(false);
      setNewVaultPin('');
      setModalError('');
      setStatus("✅ Tạo két & xác thực đầy đủ 5 tư thế thành công!");
      await executeFinalLogin(pendingKey, pendingWallet);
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

  const executeFinalLogin = async (activeKey: string, walletAddress: string) => {
    localStorage.setItem('wallet_address', walletAddress);

    try {
      const res = await fetch(`${API_URL}/photos?wallet_address=${encodeURIComponent(walletAddress)}`);
      if (res.ok) {
        onUnlockSuccess(activeKey);
      } else {
        setStatus(`❌ Lỗi kéo dữ liệu ảnh từ máy chủ (${res.status})!`);
      }
    } catch {
      onUnlockSuccess(activeKey);
    }
  };

  const handleFaceButtonClick = async () => {
    if (isScanning) return;

    if (!isLoginCamOpen) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { width: 640, height: 480, facingMode: 'user' },
          audio: false,
        });
        assertRealWebcam(stream);

        loginStreamRef.current = stream;
        if (loginVideoRef.current) {
          loginVideoRef.current.srcObject = stream;
          await loginVideoRef.current.play();
        }
        setIsLoginCamOpen(true);
        setStatus("📷 Bật camera — Bấm bắt đầu và làm theo 3 thử thách ngẫu nhiên trên màn hình.");
      } catch (err: unknown) {
        setStatus(
          err instanceof Error && err.message.includes('camera ảo')
            ? `❌ ${err.message}`
            : "❌ Không mở được camera. Hãy dùng mục Mở khóa bằng Email OTP bên phải."
        );
      }
      return;
    }

    try {
      setIsScanning(true);

      let currentDeviceId = localStorage.getItem('device_id');
      if (!currentDeviceId) {
        currentDeviceId = `device_${Math.random().toString(36).substr(2, 9)}`;
        localStorage.setItem('device_id', currentDeviceId);
      }

      const [nonce, frames] = await Promise.all([
        fetchBiometricNonce(),
        captureVerifiedPoseFrames(loginVideoRef.current, () => latestLoginTrackRef.current, 'login'),
      ]);

      const flashData = await captureFlashPair(loginVideoRef.current);

      stopStream(loginStreamRef, loginVideoRef, setIsLoginCamOpen);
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
        setStatus("✅ Nhận diện chính chủ thành công!");
        await executeFinalLogin(result.master_key, result.wallet_address);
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
    } catch (err: unknown) {
      stopStream(loginStreamRef, loginVideoRef, setIsLoginCamOpen);
      setStatus(
        `❌ ${err instanceof Error ? err.message : 'Không thể quét khuôn mặt.'} Hãy dùng Email OTP bên phải.`
      );
    } finally {
      setFlashColor(null);
      setIsScanning(false);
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
          ></div>

          <div className="fixed top-0 left-0 w-[800px] h-[600px] bg-cyan-300/20 blur-[150px] rounded-full pointer-events-none z-0 -translate-x-1/3 -translate-y-1/3"></div>
          <div className="fixed bottom-0 right-0 w-[600px] h-[600px] bg-purple-400/20 blur-[150px] rounded-full pointer-events-none z-0 translate-x-1/4 translate-y-1/4"></div>
          <div className="fixed top-0 left-0 w-full h-[3px] bg-gradient-to-r from-cyan-400 via-purple-400 to-transparent z-0"></div>

          <div className="w-[95%] max-w-[1320px] flex flex-col lg:flex-row items-center lg:items-stretch justify-center gap-12 lg:gap-0 relative z-10">
            {/* CỘT TRÁI: NHẬN DIỆN KHUÔN MẶT */}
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
                <div className="flex justify-between items-center mb-4">
                  <span className="text-slate-500 text-[10px] font-bold tracking-widest uppercase">
                    Biometric // Face ID
                  </span>
                  <div className="flex items-center gap-2 bg-emerald-50 border border-emerald-200 px-3 py-1 rounded-full">
                    <div className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></div>
                    <span className="text-emerald-600 text-[10px] font-bold">
                      {isScanning
                        ? `Đang quét ${scanProgress}%`
                        : isLoginCamOpen
                        ? 'Multi-Pose Active'
                        : 'Camera sẵn sàng'}
                    </span>
                  </div>
                </div>

                <div className="relative w-full h-[340px] sm:h-[380px] border border-slate-300 bg-slate-900 rounded-xl mb-4 flex items-center justify-center overflow-hidden shadow-inner">
                  <div className="absolute inset-4 pointer-events-none z-20">
                    <div className="absolute top-0 left-0 w-6 h-6 border-t-2 border-l-2 border-cyan-400"></div>
                    <div className="absolute top-0 right-0 w-6 h-6 border-t-2 border-r-2 border-cyan-400"></div>
                    <div className="absolute bottom-0 left-0 w-6 h-6 border-b-2 border-l-2 border-cyan-400"></div>
                    <div className="absolute bottom-0 right-0 w-6 h-6 border-b-2 border-r-2 border-cyan-400"></div>
                  </div>

                  <video
                    ref={loginVideoRef}
                    playsInline
                    muted
                    className={`w-full h-full object-cover -scale-x-100 ${isLoginCamOpen ? 'block' : 'hidden'}`}
                  />

                  <FaceMeshOverlay
                    videoRef={loginVideoRef}
                    active={isLoginCamOpen}
                    isScanning={isScanning}
                    onTrackChange={handleLoginTrackChange}
                  />

                  {!isLoginCamOpen && (
                    <div className="relative z-10 flex items-center justify-center w-full h-full p-2">
                      <img
                        src="/image_90a679.png"
                        alt="Biometric Scan"
                        className="w-auto h-full object-contain mix-blend-screen transition-transform duration-300 scale-150"
                        onError={(e) => {
                          e.currentTarget.style.display = 'none';
                          if (!e.currentTarget.parentElement?.querySelector('.error-text')) {
                            e.currentTarget.parentElement?.insertAdjacentHTML(
                              'beforeend',
                              '<div class="error-text text-xs text-slate-400 text-center">Sẵn sàng nhận diện khuôn mặt 1:N</div>'
                            );
                          }
                        }}
                      />
                    </div>
                  )}

                  <div className="absolute left-0 w-full h-[2px] bg-cyan-400 shadow-[0_0_20px_5px_#22d3ee] scan-laser-line z-20"></div>
                </div>

                {isLoginCamOpen && (
                  <div
                    className={`mb-4 text-center text-xs font-semibold px-3 py-2 rounded-lg border transition-colors ${
                      poseStepLabel
                        ? 'bg-cyan-50 text-cyan-800 border-cyan-200'
                        : loginTrack.ok
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                        : 'bg-amber-50 text-amber-700 border-amber-200'
                    }`}
                  >
                    {poseStepLabel || loginTrack.label}
                  </div>
                )}

                <div className="flex gap-2">
                  <button
                    onClick={handleFaceButtonClick}
                    disabled={isScanning}
                    className={`flex-1 flex items-center justify-center gap-3 py-4 border rounded-xl transition-all active:scale-[0.98] group disabled:opacity-60 ${
                      isLoginCamOpen
                        ? 'border-cyan-500 bg-cyan-600 text-white hover:bg-cyan-700'
                        : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    <svg
                      width="20"
                      height="20"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      className={isLoginCamOpen ? 'text-white' : 'text-slate-400 group-hover:text-cyan-500'}
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M9 10h.01M15 10h.01M9 16c1.5 1 4.5 1 6 0"
                      />
                    </svg>
                    <span className="text-[13px] font-bold uppercase tracking-wider">
                      {isScanning
                        ? `Đang xác thực ${scanProgress}%...`
                        : isLoginCamOpen
                        ? 'Bắt đầu quét thử thách'
                        : 'Nhấn để quét khuôn mặt'}
                    </span>
                  </button>

                  {isLoginCamOpen && !isScanning && (
                    <button
                      type="button"
                      onClick={() => {
                        stopStream(loginStreamRef, loginVideoRef, setIsLoginCamOpen);
                        setStatus('');
                      }}
                      className="px-4 py-4 border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-500 rounded-xl text-[12px] font-bold uppercase"
                    >
                      Tắt
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => emailInputRef.current?.focus()}
                  className="mt-3 w-full text-center text-xs text-slate-500 hover:text-purple-600 font-medium transition-colors"
                >
                  Không quét được khuôn mặt? Mở khóa dự phòng bằng Email OTP →
                </button>
              </div>
            </div>

            <div className="hidden lg:flex flex-col items-center justify-center relative w-16 h-[500px] shrink-0">
              <div className="w-[1px] h-full bg-gradient-to-b from-transparent via-slate-200 to-transparent"></div>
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
                        <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"></path>
                        <polyline points="3.27 6.96 12 12.01 20.73 6.96"></polyline>
                        <line x1="12" y1="22.08" x2="12" y2="12"></line>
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
                    <rect x="2" y="4" width="20" height="16" rx="2"></rect>
                    <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"></path>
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
                    <path d="M22 2L11 13"></path>
                    <path d="M22 2l-7 20-4-9-9-4 20-7z"></path>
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
                  stopStream(registerStreamRef, registerVideoRef, setIsRegisterCamOpen);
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
                  const currentDeviceId =
                    localStorage.getItem('device_id') ||
                    `device_${Math.random().toString(36).substr(2, 9)}`;
                  localStorage.setItem('device_id', currentDeviceId);

                  const verifyData = await verifyOtpCode({
                    wallet_address: pendingWallet,
                    otp_code: code,
                    new_device_id: currentDeviceId,
                  });

                  // Nếu mở khóa bằng Email OTP (không qua Face ID) -> yêu cầu nhập Mã PIN riêng để giải mã cục bộ
                  if (verifyData.requires_pin && verifyData.encrypted_key_recovery) {
                    setTimeout(() => {
                      setShowOtpModal(false);
                      setPendingEncryptedRecovery(verifyData.encrypted_key_recovery!);
                      setRecoveryPinInput('');
                      setPinModalError('');
                      setShowPinModal(true);
                      setStatus("🔑 Nhập Mã PIN riêng của bạn để giải mã két sắt.");
                    }, 600);
                    return true;
                  }

                  // Nếu xác thực OTP cho thiết bị lạ sau khi đã quét mặt khớp -> mở két luôn
                  if (verifyData.master_key) {
                    setTimeout(async () => {
                      setShowOtpModal(false);
                      setStatus("✅ Xác thực OTP thành công! Đang mở két...");
                      await executeFinalLogin(
                        verifyData.master_key!,
                        verifyData.wallet_address || pendingWallet
                      );
                    }, 800);
                    return true;
                  }

                  setStatus("❌ Không nhận được dữ liệu khóa từ máy chủ.");
                  return false;
                } catch (err: unknown) {
                  setStatus(`❌ ${err instanceof Error ? err.message : "OTP không hợp lệ"}`);
                  return false;
                }
              }}
              onResend={() => {
                requestOtpByEmail(recoveryEmail)
                  .then(() => setStatus("✅ Đã gửi lại mã OTP mới."))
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
            {/* Thanh tiêu đề nền đen nghiêng góc */}
            <div className="bg-black text-white px-4 py-3 -rotate-[1.5deg] mb-1.5 shadow-[4px_4px_0px_rgba(0,0,0,0.15)]">
              <p className="font-mono font-bold text-xs sm:text-sm uppercase tracking-wider leading-relaxed">
                XÁC THỰC BẢO MẬT: NHẬP MÃ PIN RIÊNG CỦA BẠN (ĐỂ GIẢI MÃ KÉT SAU OTP):
              </p>
            </div>

            {/* Ô nhập mật khẩu / Mã PIN viền đen + bóng đổ cứng */}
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

            {/* Hai nút HỦY / XÁC NHẬN góc vuông viền đen */}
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

      {/* LỚP PHỦ NHÁY SÁNG PHẢN CHIẾU CHỦ ĐỘNG (ACTIVE FLASH LIVENESS) */}
      {flashColor && (
        <div
          style={{ backgroundColor: flashColor }}
          className="fixed inset-0 z-[120000] opacity-85 pointer-events-none transition-opacity duration-75"
        />
      )}

      {/* TOAST TRẠNG THÁI (NẰM TRÊN CẢ MODAL) */}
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
        .custom-scrollbar::-webkit-scrollbar { width: 5px; }
        .custom-scrollbar::-webkit-scrollbar-track { background: transparent; }
        .custom-scrollbar::-webkit-scrollbar-thumb { background: #cbd5e1; border-radius: 10px; }
        .custom-scrollbar::-webkit-scrollbar-thumb:hover { background: #94a3b8; }
      `,
        }}
      />
    </>
  );
}