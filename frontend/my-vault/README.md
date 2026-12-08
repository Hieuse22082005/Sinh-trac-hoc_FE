This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.


## Bảo vệ két và tệp media

Đặt `NEXT_PUBLIC_API_URL` trỏ tới backend. Session ký số do backend cấp chỉ nằm trong state React và tự hết hạn sau một giờ. Ảnh/video tải lên mới được mã hóa AES-GCM phía trình duyệt với envelope `HUSHv2`. Tệp AES-CBC cũ vẫn được giải mã theo định dạng tương thích. SHA-256 metadata được kiểm tra trước khi giải mã; AES-GCM cũng xác thực nội dung và IV.

Đổi PIN yêu cầu PIN hiện tại, khuôn mặt và OTP. PIN hiện tại được kiểm tra tại trình duyệt; máy chủ không thể tự xác nhận PIN cũ, nên chỉ nhận bản bọc mới sau khi Face ID và OTP đã xác thực. Mục “Quên PIN?” có cả ở màn hình khóa và trong két đang mở; luồng này yêu cầu quét khuôn mặt sống và OTP gửi tới email khôi phục đã lưu. PIN và khóa chủ chỉ ở bộ nhớ giao diện trong các thao tác này.

## Chạy local

Tạo `.env.local` trong thư mục `frontend/my-vault` từ `.env.example`, điền Supabase URL/anon key và giữ `NEXT_PUBLIC_API_URL=http://127.0.0.1:8000` cho backend local. Cài dependencies bằng `npm install`, sau đó chạy `npm run dev` để mở giao diện ở `http://localhost:3000`. Cần chạy backend và áp dụng migration bảo mật trước khi thử luồng PIN hoặc tải media.

Nếu Face ID báo không kết nối được backend, thông báo sẽ hiển thị URL đang gọi. Kiểm tra backend đã chạy, `NEXT_PUBLIC_API_URL` trỏ đúng URL đó, và backend đã nạp các secret bắt buộc từ `backend/.env`.
