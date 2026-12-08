"use client";
import { useState } from 'react';
import LoginScreen from '../components/LoginScreen';
import VaultGallery from '../components/VaultGallery';

export default function Home() {
  const [isUnlocked, setIsUnlocked] = useState(false);
  const [showVideo, setShowVideo] = useState(false);
  // Lưu masterKey 100% trên RAM (React State), tự xóa khi F5 hoặc đóng tab
  const [masterKey, setMasterKey] = useState('');
  const [sessionToken, setSessionToken] = useState('');

  // 1. NẠP CHÌA KHÓA VÀO RAM VÀ BẬT VIDEO KHI MỞ KÉT THÀNH CÔNG
  const handleUnlockSuccess = (key: string, token: string) => {
    setMasterKey(key);
    setSessionToken(token);
    setShowVideo(true);
  };

  // 2. XÓA CHÌA KHÓA KHỎI RAM KHI KHÓA KÉT
  const handleLock = () => {
    setIsUnlocked(false);
    setMasterKey('');
    setSessionToken('');
  };

  return (
    <main className="min-h-screen bg-[#0A0D14] text-slate-200 font-sans selection:bg-indigo-500/30">
      {showVideo && (
        <div className="fixed inset-0 z-[100] bg-black flex items-center justify-center animate-in fade-in duration-500">
          <video
            src="/mo-ket.mp4"
            autoPlay
            playsInline
            onEnded={() => {
              setShowVideo(false);
              setIsUnlocked(true);
            }}
            className="w-full h-full object-cover"
          />
          <button
            onClick={() => { setShowVideo(false); setIsUnlocked(true); }}
            className="absolute top-8 right-8 px-4 py-2 bg-black/60 hover:bg-black/90 text-white text-sm font-bold rounded-lg backdrop-blur-md border border-white/10 shadow-lg transition-all active:scale-95 z-[101]"
          >
            Bỏ qua &gt;&gt;
          </button>
        </div>
      )}

      {!isUnlocked && !showVideo ? (
        <div className="max-w-6xl mx-auto p-4 md:p-8 flex items-center justify-center min-h-screen">
          <LoginScreen onUnlockSuccess={handleUnlockSuccess} />
        </div>
      ) : isUnlocked && !showVideo ? (
        <VaultGallery
          masterKeyString={masterKey}
          sessionToken={sessionToken}
          onLock={handleLock}
        />
      ) : null}
    </main>
  );
}