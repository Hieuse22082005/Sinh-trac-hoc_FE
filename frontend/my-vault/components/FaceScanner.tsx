"use client";
import { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { FilesetResolver, FaceLandmarker } from '@mediapipe/tasks-vision';
import { fetchBiometricNonce, stripBase64Prefix } from '@/lib/biometricsApi';

/** Bảng cấu hình ngưỡng đầu vào (chỉnh trực tiếp các thông số tại đây) */
export const POSE_THRESHOLDS = {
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
  streakNeeded: 3,
};

export type PoseDirection =
  | 'center'
  | 'left'
  | 'right'
  | 'up'
  | 'down'
  | 'smile'
  | 'unknown';

export interface FaceTrackInfo {
  ok: boolean;
  label: string;
  pose: PoseDirection;
  noseX: number;
  noseY: number;
}

export interface FlashPairResult {
  preFlash: string;
  postFlash: string;
  chosen: string;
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
];

function buildFullRegistrationChallenges() {
  const total = CHALLENGE_POOL.length;
  return CHALLENGE_POOL.map((item, idx) => ({
    ...item,
    instruction: `Bước ${idx + 1}/${total}: ${item.instruction}`,
    shots: 2,
    streakNeeded: POSE_THRESHOLDS.streakNeeded,
  }));
}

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

export function assertRealWebcam(stream: MediaStream) {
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

export async function getFaceLandmarker(): Promise<FaceLandmarker | null> {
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

/** Định vị 478 điểm landmark khuôn mặt & phân tích Trái / Phải / Lên / Xuống / Mỉm cười */
export function FaceMeshOverlay({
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
              ctx.strokeRect(x1, y1, fw, y2 - y1);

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

/** Chụp chuỗi frame xác thực tư thế (dùng chung cho cả Đăng ký, Đăng nhập và Đổi PIN) */
export async function captureVerifiedPoseFrames(
  videoEl: HTMLVideoElement | null,
  getTrack: () => FaceTrackInfo,
  mode: 'register' | 'login',
  onProgress?: (info: { stepLabel: string; statusText: string; progress: number }) => void
): Promise<string[]> {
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
        onProgress?.({
          stepLabel: `${step.instruction} (${streak}/${step.streakNeeded})`,
          statusText: `⏳ Đã nhận đúng động tác, giữ nhẹ (${streak}/${step.streakNeeded})...`,
          progress: Math.round((frames.length / totalShots) * 100),
        });
        if (streak >= step.streakNeeded) {
          verified = true;
          capturedAnchors.push({ x: cur.noseX, y: cur.noseY });
          break;
        }
      } else {
        streak = 0;
        onProgress?.({
          stepLabel: `${step.instruction}`,
          statusText: `👀 ${step.instruction} (${cur.label})`,
          progress: Math.round((frames.length / totalShots) * 100),
        });
      }

      await new Promise((r) => setTimeout(r, 110));
    }

    if (!verified) {
      throw new Error(`Hết thời gian cho "${step.instruction}". Vui lòng đứng đúng khoảng cách và làm rõ động tác.`);
    }

    for (let i = 0; i < step.shots; i++) {
      ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
      frames.push(stripBase64Prefix(canvas.toDataURL('image/jpeg', 0.94)));
      onProgress?.({
        stepLabel: `${step.instruction}`,
        statusText: `📸 Đang ghi nhận khung hình...`,
        progress: Math.round((frames.length / totalShots) * 100),
      });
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

  onProgress?.({ stepLabel: '', statusText: '', progress: 0 });
  return frames;
}

/** Chụp cặp ảnh trước/sau khi nháy đèn màn hình toàn màn hình */
export async function captureFlashPair(
  videoEl: HTMLVideoElement | null,
  setFlashColor: (color: string | null) => void,
  chosen: string
): Promise<FlashPairResult | null> {
  if (!videoEl || videoEl.readyState < 2 || videoEl.videoWidth === 0) return null;
  const canvas = document.createElement('canvas');
  canvas.width = videoEl.videoWidth;
  canvas.height = videoEl.videoHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
  const preFlash = stripBase64Prefix(canvas.toDataURL('image/jpeg', 0.92));

  setFlashColor(chosen);
  await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
  await new Promise((r) => setTimeout(r, 450));

  ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
  const postFlash = stripBase64Prefix(canvas.toDataURL('image/jpeg', 0.92));
  setFlashColor(null);

  return { preFlash, postFlash, chosen };
}

/** Component giao diện quét khuôn mặt chuẩn dùng chung giữa LoginScreen và VaultGallery */
export default function FaceBiometricScanner({
  autoStart = false,
  darkTheme = false,
  showCloseButton = true,
  idleImageSrc = '/image_90a679.png',
  idleLabel = 'Nhấn để quét khuôn mặt',
  activeLabel = 'Bắt đầu quét thử thách',
  onStatusChange,
  onScanComplete,
  onError,
  stopRef,
}: {
  autoStart?: boolean;
  darkTheme?: boolean;
  showCloseButton?: boolean;
  idleImageSrc?: string;
  idleLabel?: string;
  activeLabel?: string;
  onStatusChange?: (status: string) => void;
  onScanComplete: (
    data: { frames: string[]; nonce: string; flashData: FlashPairResult | null },
    stopCamera: () => void
  ) => Promise<void>;
  onError?: (errMsg: string) => void;
  stopRef?: React.MutableRefObject<(() => void) | null>;
}) {
  const [isCamOpen, setIsCamOpen] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState(0);
  const [poseStepLabel, setPoseStepLabel] = useState('');
  const [flashColor, setFlashColor] = useState<string | null>(null);
  const [track, setTrack] = useState<FaceTrackInfo>({
    ok: false,
    label: 'Đang tìm khuôn mặt...',
    pose: 'unknown',
    noseX: 0,
    noseY: 0,
  });

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const latestTrackRef = useRef<FaceTrackInfo>(track);

  const handleTrackChange = useCallback((info: FaceTrackInfo) => {
    latestTrackRef.current = info;
    setTrack(info);
  }, []);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setIsCamOpen(false);
    setFlashColor(null);
  }, []);

  useEffect(() => {
    if (stopRef) {
      stopRef.current = stopCamera;
    }
  }, [stopRef, stopCamera]);

  const startCamera = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: 640, height: 480, facingMode: 'user' },
        audio: false,
      });
      assertRealWebcam(stream);

      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setIsCamOpen(true);
      onStatusChange?.("📷 Bật camera — Bấm bắt đầu và làm theo 3 thử thách ngẫu nhiên trên màn hình.");
    } catch (err: unknown) {
      const msg =
        err instanceof Error && err.message.includes('camera ảo')
          ? err.message
          : "Không mở được camera. Vui lòng cấp quyền webcam trên trình duyệt.";
      onError?.(msg);
      onStatusChange?.(`❌ ${msg}`);
    }
  }, [onError, onStatusChange]);

  useEffect(() => {
    if (autoStart) {
      startCamera();
    }
    return () => {
      stopCamera();
    };
  }, [autoStart, startCamera, stopCamera]);

  const handleActionClick = async () => {
    if (isScanning) return;

    if (!isCamOpen) {
      await startCamera();
      return;
    }

    try {
      setIsScanning(true);
      // Capture liveness while the user is still facing the camera. The pose
      // challenges below can leave the head turned or off-center, while the
      // server evaluates the flash response in the center of the frame.
      const challenge = await fetchBiometricNonce();
      const flashData = await captureFlashPair(videoRef.current, setFlashColor, challenge.flash_color);
      const frames = await captureVerifiedPoseFrames(
        videoRef.current,
        () => latestTrackRef.current,
        'login',
        ({ stepLabel, statusText, progress }) => {
          setPoseStepLabel(stepLabel);
          setScanProgress(progress);
          if (statusText) onStatusChange?.(statusText);
        }
      );
      await onScanComplete({ frames, nonce: challenge.nonce, flashData }, stopCamera);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Không thể quét khuôn mặt.';
      onError?.(msg);
      onStatusChange?.(`❌ ${msg}`);
    } finally {
      setFlashColor(null);
      setIsScanning(false);
      setPoseStepLabel('');
      setScanProgress(0);
    }
  };

  return (
    <>
      <div className="flex justify-between items-center mb-4">
        <span className={`text-[10px] font-bold tracking-widest uppercase ${darkTheme ? 'text-slate-400' : 'text-slate-500'}`}>
          Biometric // Face ID
        </span>
        <div
          className={`flex items-center gap-2 px-3 py-1 rounded-full border ${
            darkTheme ? 'bg-emerald-500/10 border-emerald-400/30' : 'bg-emerald-50 border-emerald-200'
          }`}
        >
          <div className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
          <span className={`text-[10px] font-bold ${darkTheme ? 'text-emerald-400' : 'text-emerald-600'}`}>
            {isScanning ? `Đang quét ${scanProgress}%` : isCamOpen ? 'Multi-Pose Active' : 'Camera sẵn sàng'}
          </span>
        </div>
      </div>

      <div className="relative w-full h-[340px] sm:h-[380px] border border-slate-300/60 bg-slate-900 rounded-xl mb-4 flex items-center justify-center overflow-hidden shadow-inner">
        <div className="absolute inset-4 pointer-events-none z-20">
          <div className="absolute top-0 left-0 w-6 h-6 border-t-2 border-l-2 border-cyan-400" />
          <div className="absolute top-0 right-0 w-6 h-6 border-t-2 border-r-2 border-cyan-400" />
          <div className="absolute bottom-0 left-0 w-6 h-6 border-b-2 border-l-2 border-cyan-400" />
          <div className="absolute bottom-0 right-0 w-6 h-6 border-b-2 border-r-2 border-cyan-400" />
        </div>

        <video
          ref={videoRef}
          playsInline
          muted
          className={`w-full h-full object-cover -scale-x-100 ${isCamOpen ? 'block' : 'hidden'}`}
        />

        <FaceMeshOverlay
          videoRef={videoRef}
          active={isCamOpen}
          isScanning={isScanning}
          onTrackChange={handleTrackChange}
        />

        {!isCamOpen && (
          <div className="relative z-10 flex items-center justify-center w-full h-full p-2">
            <img
              src={idleImageSrc}
              alt="Biometric Scan"
              className="w-auto h-full object-contain mix-blend-screen transition-transform duration-300 scale-150"
              onError={(e) => {
                e.currentTarget.style.display = 'none';
                if (!e.currentTarget.parentElement?.querySelector('.error-text')) {
                  e.currentTarget.parentElement?.insertAdjacentHTML(
                    'beforeend',
                    '<div class="error-text text-xs text-slate-400 text-center">Sẵn sàng nhận diện khuôn mặt</div>'
                  );
                }
              }}
            />
          </div>
        )}

        <div className="absolute left-0 w-full h-[2px] bg-cyan-400 shadow-[0_0_20px_5px_#22d3ee] scan-laser-line z-20" />
      </div>

      {isCamOpen && (
        <div
          className={`mb-4 text-center text-xs font-semibold px-3 py-2 rounded-lg border transition-colors ${
            poseStepLabel
              ? darkTheme
                ? 'bg-cyan-500/15 text-cyan-300 border-cyan-400/40'
                : 'bg-cyan-50 text-cyan-800 border-cyan-200'
              : track.ok
              ? darkTheme
                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-400/40'
                : 'bg-emerald-50 text-emerald-700 border-emerald-200'
              : darkTheme
              ? 'bg-amber-500/15 text-amber-300 border-amber-400/40'
              : 'bg-amber-50 text-amber-700 border-amber-200'
          }`}
        >
          {poseStepLabel || track.label}
        </div>
      )}

      <div className="flex gap-2">
        <button
          type="button"
          onClick={handleActionClick}
          disabled={isScanning}
          className={`flex-1 flex items-center justify-center gap-3 py-4 border rounded-xl transition-all active:scale-[0.98] group disabled:opacity-60 ${
            isCamOpen
              ? 'border-cyan-500 bg-cyan-600 text-white hover:bg-cyan-700'
              : darkTheme
              ? 'border-white/15 bg-white/5 text-slate-200 hover:bg-white/10'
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
            className={isCamOpen ? 'text-white' : 'text-slate-400 group-hover:text-cyan-500'}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M9 10h.01M15 10h.01M9 16c1.5 1 4.5 1 6 0"
            />
          </svg>
          <span className="text-[13px] font-bold uppercase tracking-wider">
            {isScanning ? `Đang xác thực ${scanProgress}%...` : isCamOpen ? activeLabel : idleLabel}
          </span>
        </button>

        {showCloseButton && isCamOpen && !isScanning && (
          <button
            type="button"
            onClick={() => {
              stopCamera();
              onStatusChange?.('');
            }}
            className={`px-4 py-4 border rounded-xl text-[12px] font-bold uppercase ${
              darkTheme
                ? 'border-white/15 bg-white/5 text-slate-300 hover:bg-white/10'
                : 'border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-500'
            }`}
          >
            Tắt
          </button>
        )}
      </div>

      {/* PORTAL RA THẲNG document.body ĐỂ THOÁT KHỎI backdrop-blur VÀ PHỦ 100% TOÀN MÀN HÌNH */}
      {flashColor &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            style={{ backgroundColor: flashColor }}
            className="fixed inset-0 w-screen h-screen z-[999999] opacity-100 pointer-events-none"
          />,
          document.body
        )}
    </>
  );
}
