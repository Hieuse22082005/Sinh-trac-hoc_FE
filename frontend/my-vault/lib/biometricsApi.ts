const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || "http://127.0.0.1:8000";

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
  wallet_address: string;
  recovery_email: string;
}

export interface RequestOtpByWalletResponse {
  status: string;
  message: string;
  recovery_email: string;
}

export interface VerifyOtpResponse {
  status: string;
  message: string;
  wallet_address: string;
  master_key?: string;
  encrypted_key_recovery?: string;
  requires_pin?: boolean;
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

export async function fetchBiometricNonce(): Promise<string> {
  const res = await fetch(`${API_BASE_URL}/biometrics/nonce`, {
    method: "GET",
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error("Không lấy được mã phiên Nonce từ Backend.");
  }
  const data = await res.json();
  return data.nonce;
}

export async function registerFaceBiometrics(
  params: RegisterFaceParams
): Promise<{ status: string; message: string }> {
  const res = await fetch(`${API_BASE_URL}/biometrics/register`, {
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
  const res = await fetch(`${API_BASE_URL}/biometrics/identify`, {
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
  const res = await fetch(`${API_BASE_URL}/auth/request-otp-by-email`, {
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
  walletAddress: string
): Promise<RequestOtpByWalletResponse> {
  const res = await fetch(`${API_BASE_URL}/request-otp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ wallet_address: walletAddress.trim() }),
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.detail || "Không thể gửi mã OTP tới Email bảo mật.");
  }
  return data;
}

export async function verifyOtpCode(params: {
  wallet_address: string;
  otp_code: string;
  new_device_id?: string;
}): Promise<VerifyOtpResponse> {
  const res = await fetch(`${API_BASE_URL}/verify-otp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      wallet_address: params.wallet_address,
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
  const res = await fetch(`${API_BASE_URL}/auth/change-pin`, {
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