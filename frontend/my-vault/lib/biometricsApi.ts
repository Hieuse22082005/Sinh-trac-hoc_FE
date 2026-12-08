export const API_BASE_URL = (process.env.NEXT_PUBLIC_API_URL || "http://127.0.0.1:8000").replace(/\/+$/, "");

async function fetchBackend(path: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(`${API_BASE_URL}${path}`, init);
  } catch (error) {
    if (error instanceof TypeError) {
      throw new Error(`Không kết nối được backend tại ${API_BASE_URL}. Kiểm tra backend đã khởi động và CORS_ALLOWED_ORIGINS có địa chỉ frontend.`);
    }
    throw error;
  }
}

export interface IdentifyResponse {
  status:
    | "success"
    | "otp_required"
    | "locked"
    | "spoof_detected"
    | "rejected"
    | "ambiguous_match";
  wallet_address?: string;
  recovery_email?: string;
  master_key?: string;
  pin_change_token?: string | null;
  session_token?: string;
  message?: string;
}

export interface RegisterFaceParams {
  wallet_address: string;
  frames_base64: string[];
  raw_master_key: string;
  recovery_email: string;
  encrypted_key_recovery: string;
  device_id?: string;
}

export interface IdentifyFaceParams {
  frames_base64: string[];
  nonce: string;
  device_id?: string | null;
  wallet_address?: string | null;
  pre_flash_frame?: string | null;
  post_flash_frame?: string | null;
  flash_color?: string | null;
}

export interface RequestOtpResponse {
  status: string;
  message: string;
  otp_challenge: string;
}

export interface RequestOtpByWalletResponse {
  status: string;
  message: string;
  recovery_email: string;
}

export interface VerifyOtpResponse {
  status: string;
  message: string;
  wallet_address?: string;
  master_key?: string;
  encrypted_key_recovery?: string;
  requires_pin?: boolean;
  recovery_token?: string;
}

export async function completeRecovery(params: { wallet_address: string; recovery_token: string; proof: string }): Promise<{ session_token: string }> {
  const res = await fetchBackend('/auth/complete-recovery', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.detail || 'Không xác nhận được PIN khôi phục.');
  return data;
}

export async function fetchRecoveryEnvelope(walletAddress: string, sessionToken: string): Promise<{ encrypted_key_recovery: string | null; recovery_email: string | null }> {
  const res = await fetchBackend(`/vault/recovery-envelope?wallet_address=${encodeURIComponent(walletAddress)}`, {
    headers: { Authorization: `Bearer ${sessionToken}` }, cache: 'no-store',
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.detail || 'Không thể đọc thiết lập khôi phục của két.');
  return data;
}

export async function requestEmailChangeOtp(walletAddress: string, sessionToken: string): Promise<{ status: string; recovery_email: string }> {
  const res = await fetchBackend(`/auth/request-email-change-otp?wallet_address=${encodeURIComponent(walletAddress)}`, {
    method: 'POST', headers: { Authorization: `Bearer ${sessionToken}` },
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.detail || 'Không thể gửi OTP tới email đang lưu.');
  return data;
}

export interface ChangePinParams {
  wallet_address: string;
  pin_change_token: string;
  otp_code: string;
  new_encrypted_key_recovery: string;
}

export function stripBase64Prefix(dataUrl: string): string {
  const commaIndex = dataUrl.indexOf(",");
  return commaIndex !== -1 ? dataUrl.slice(commaIndex + 1) : dataUrl;
}

export async function fetchBiometricNonce(): Promise<{ nonce: string; flash_color: string }> {
  const res = await fetchBackend("/biometrics/nonce", {
    method: "GET",
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error("Không lấy được mã phiên Nonce từ Backend.");
  }
  const data = await res.json();
  if (!data.nonce || !data.flash_color) throw new Error("Backend không trả challenge liveness hợp lệ.");
  return { nonce: data.nonce, flash_color: data.flash_color };
}

export async function registerFaceBiometrics(
  params: RegisterFaceParams
): Promise<{ status: string; message: string; session_token: string }> {
  const res = await fetchBackend("/biometrics/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      wallet_address: params.wallet_address.trim(),
      frames_base64: params.frames_base64,
      raw_master_key: params.raw_master_key,
      recovery_email: params.recovery_email.trim().toLowerCase(),
      encrypted_key_recovery: params.encrypted_key_recovery,
      device_id: params.device_id ?? null,
      cos_thresh: 0.42,
    }),
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.detail || "Đăng ký khuôn mặt thất bại.");
  }
  return data;
}

export async function identifyFaceBiometrics(
  params: IdentifyFaceParams
): Promise<IdentifyResponse> {
  const res = await fetchBackend("/biometrics/identify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      frames_base64: params.frames_base64,
      nonce: params.nonce,
      device_id: params.device_id ?? null,
      device_info: typeof navigator !== "undefined" ? navigator.userAgent : "Web Browser",
      wallet_address: params.wallet_address ?? null,
      pre_flash_frame: params.pre_flash_frame ?? null,
      post_flash_frame: params.post_flash_frame ?? null,
      flash_color: params.flash_color ?? null,
      cos_thresh: 0.5,
      fft_thresh: 0.45,
      lbp_thresh: 0.4,
      rppg_thresh: 0.25,
      gamma_target: 1.2,
      margin_thresh: 0.08,
    }),
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.detail || "Lỗi xác thực khuôn mặt.");
  }
  return data;
}

export async function requestOtpByEmail(email: string): Promise<RequestOtpResponse> {
  const res = await fetchBackend("/auth/request-otp-by-email", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: email.trim().toLowerCase() }),
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.detail || "Không tìm thấy Két sắt liên kết với Email này.");
  }
  return data;
}

export async function requestOtpByWallet(
  walletAddress: string,
  pinChangeToken: string
): Promise<RequestOtpByWalletResponse> {
  const res = await fetchBackend("/request-otp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ wallet_address: walletAddress.trim(), pin_change_token: pinChangeToken.trim() }),
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.detail || "Không thể gửi mã OTP tới Email bảo mật.");
  }
  return data;
}

export async function verifyOtpCode(params: {
  otp_challenge: string;
  otp_code: string;
  new_device_id?: string;
}): Promise<VerifyOtpResponse> {
  const res = await fetchBackend("/verify-otp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      otp_challenge: params.otp_challenge,
      otp_code: params.otp_code.trim(),
      new_device_id: params.new_device_id ?? null,
    }),
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.detail || "Mã OTP không hợp lệ hoặc đã hết hạn.");
  }
  return data;
}

export async function changeRecoveryPin(
  params: ChangePinParams
): Promise<{ status: string; message: string }> {
  const res = await fetchBackend("/auth/change-pin", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      wallet_address: params.wallet_address.trim(),
      pin_change_token: params.pin_change_token.trim(),
      otp_code: params.otp_code.trim(),
      new_encrypted_key_recovery: params.new_encrypted_key_recovery.trim(),
    }),
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.detail || "Đổi Mã PIN khôi phục thất bại.");
  }
  return data;
}
