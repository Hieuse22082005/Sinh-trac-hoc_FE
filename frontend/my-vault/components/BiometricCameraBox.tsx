"use client";

import React, { useEffect, useRef, useState } from "react";
import { stripBase64Prefix } from "../lib/biometricsApi";

interface BiometricCameraBoxProps {
  buttonLabel: string;
  isBusy?: boolean;
  onCaptureComplete: (framesBase64: string[]) => Promise<void>;
}

export default function BiometricCameraBox({
  buttonLabel,
  isBusy = false,
  onCaptureComplete,
}: BiometricCameraBoxProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [cameraActive, setCameraActive] = useState(false);
  const [progress, setProgress] = useState(0);
  const [camError, setCamError] = useState<string | null>(null);

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  };

  useEffect(() => {
    return () => stopCamera();
  }, []);

  const startCamera = async (): Promise<boolean> => {
    try {
      setCamError(null);
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: 640, height: 480, facingMode: "user" },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraActive(true);
      return true;
    } catch {
      setCamError("Không mở được camera. Vui lòng cấp quyền webcam trên trình duyệt.");
      return false;
    }
  };

  const handleScanClick = async () => {
    setCamError(null);
    let ready = cameraActive;
    if (!ready) {
      ready = await startCamera();
      if (!ready) return;
      await new Promise((r) => setTimeout(r, 350));
    }

    const video = videoRef.current;
    if (!video) return;

    const canvas = document.createElement("canvas");
    canvas.width = 480;
    canvas.height = 360;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const frames: string[] = [];
    for (let i = 1; i <= 10; i++) {
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      frames.push(stripBase64Prefix(canvas.toDataURL("image/jpeg", 0.9)));
      setProgress(i * 10);
      if (i < 10) {
        await new Promise((r) => setTimeout(r, 110));
      }
    }

    stopCamera();
    setProgress(0);
    await onCaptureComplete(frames);
  };

  return (
    <div className="w-full space-y-3">
      {cameraActive && (
        <div className="relative aspect-video w-full overflow-hidden rounded-xl border border-zinc-700 bg-black">
          <video
            ref={videoRef}
            playsInline
            muted
            className="h-full w-full -scale-x-100 object-cover"
          />
          {progress > 0 && (
            <div className="absolute inset-x-0 bottom-0 bg-black/75 p-2">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                <div
                  className="h-full bg-emerald-500 transition-all duration-100"
                  style={{ width: `${progress}%` }}
                />
              </div>
            </div>
          )}
        </div>
      )}

      {camError && <p className="text-xs text-red-400">{camError}</p>}

      <button
        type="button"
        disabled={isBusy || progress > 0}
        onClick={handleScanClick}
        className="w-full rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-emerald-500 disabled:opacity-50"
      >
        {progress > 0 ? "Đang quét khuôn mặt..." : isBusy ? "Đang xác thực..." : buttonLabel}
      </button>
    </div>
  );
}