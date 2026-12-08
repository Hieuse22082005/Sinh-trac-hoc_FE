'use client';

/** @deprecated Use the authenticated recovery-email flow in VaultGallery. */
export default function EmailRecoveryForm() {
  return (
    <p role="note" className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-700">
      Biểu mẫu email cũ đã được tắt vì ghi thẳng vào bảng dữ liệu. Hãy dùng mục Email khôi phục trong két để xác thực phiên, PIN và OTP.
    </p>
  );
}
