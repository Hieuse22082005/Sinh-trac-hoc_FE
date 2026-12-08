# 🎨 Hush - Frontend (Client-side E2EE Vault)

Giao diện người dùng cho hệ thống két sắt lưu trữ ảnh/video bảo mật cao **Hush**. Frontend không chỉ đảm nhiệm phần hiển thị mà còn thực thi toàn bộ quy trình **mã hóa đầu cuối (E2EE)**, dẫn xuất khóa mật mã và thu thập tín hiệu sinh trắc học chống giả mạo ngay trên trình duyệt, đảm bảo dữ liệu luôn được khóa kín trước khi rời khỏi thiết bị.

## ✨ Tính năng nổi bật
- **Mã hóa đầu cuối đa phiên bản (Client-Side E2EE):**
  - Tệp ảnh/video mới và ảnh thu nhỏ được mã hóa chuẩn **AES-GCM (`HUSHv2`)** ngay trên RAM trình duyệt, kèm đối chiếu mã băm toàn vẹn **SHA-256** trước khi giải mã hiển thị.
  - Duy trì khả năng tương thích ngược để đọc và giải mã các tệp **AES-CBC** (`crypto-js`) đã lưu trước đây.
- **Bảo vệ khóa chủ & Luồng PIN khôi phục (Zero-Knowledge):** Dẫn xuất khóa khôi phục từ Email và Mã PIN riêng bằng **PBKDF2**; tách biệt rõ luồng **Quên PIN** ở màn hình khóa và luồng **Đổi PIN** (yêu cầu xác thực kép Khuôn mặt + Email OTP).
- **Xác thực khuôn mặt đa góc & Chống giả mạo chủ động:**
  - Sử dụng **MediaPipe FaceLandmarker** theo dõi 478 điểm mốc khuôn mặt theo thời gian thực, kiểm soát khoảng cách chuẩn và bắt buộc hoàn thành chuỗi thử thách 5 tư thế/biểu cảm.
  - Tích hợp thử thách phản xạ ánh sáng 3D (**Active Flash Liveness**) bằng cách nháy màu màn hình ngẫu nhiên và chụp cặp khung hình trước/sau để gửi Backend đối chiếu độ nổi khối.
- **Phiên API ký số trên RAM & Bảo vệ thời gian thực:**
  - Lưu trữ khóa giải mã (`master_key`) và `session_token` ký số từ Backend hoàn toàn trên **RAM** (tự động xóa khi đóng tab hoặc tải lại trang) để xác thực quyền truy xuất media.
  - Lắng nghe sự kiện **Supabase Realtime** (`postgres_changes`) trên bảng `passkeys` để lập tức xóa khóa trên RAM và **Force Logout** nếu phát hiện đăng nhập từ thiết bị khác.
- **Giao diện Glassmorphism hiện đại:** Thiết kế bằng Tailwind CSS, hỗ trợ kéo thả tải tệp, xem trước media giải mã trực tiếp và cụm Modal xác thực OTP/đổi Email/đổi PIN độc lập.

## 🛠 Công nghệ sử dụng
- **Framework:** Next.js (React, TypeScript)
- **Styling:** Tailwind CSS, Lucide React
- **Thị giác máy tính & Sinh trắc học:** `@mediapipe/tasks-vision` (FaceLandmarker)
- **Mật mã & Bảo mật:** Web Crypto API (`AES-GCM`, `PBKDF2`, `SHA-256`), `crypto-js` (tương thích `AES-CBC`)
- **Database & Realtime Client:** `@supabase/supabase-js`

---

## 🚀 Hướng dẫn cài đặt & Khởi chạy

### 1. Cài đặt các thư viện phụ thuộc
Di chuyển vào thư mục frontend (hoặc thư mục gốc chứa `package.json`) và chạy lệnh:

```bash
npm install
```

### 2. Cấu hình biến môi trường (`.env.local`)
Tạo tệp `.env.local` ở thư mục gốc của dự án Frontend và bổ sung các biến kết nối tới Supabase cùng Backend API:

```ini
NEXT_PUBLIC_SUPABASE_URL=[https://your-project.supabase.co](https://your-project.supabase.co)
NEXT_PUBLIC_SUPABASE_ANON_KEY=your-supabase-anon-key
NEXT_PUBLIC_API_URL=[http://127.0.0.1:8000](http://127.0.0.1:8000)
```

> **Lưu ý:** Đảm bảo địa chỉ và cổng của `NEXT_PUBLIC_API_URL` khớp với máy chủ FastAPI đang chạy, đồng thời origin của Frontend (`http://localhost:3000`) đã được cho phép trong `CORS_ALLOWED_ORIGINS` của Backend.

### 3. Khởi chạy môi trường phát triển
```bash
npm run dev
```

- Ứng dụng sẽ hoạt động tại địa chỉ: [http://localhost:3000](http://localhost:3000)

---

## 🔐 Kiến trúc Bảo mật Phía Client

| Thành phần | Cơ chế hoạt động |
| :--- | :--- |
| **Thu nhận Sinh trắc học** | **MediaPipe FaceLandmarker** lọc chất lượng khung hình, ép quay đủ 5 tư thế và kết hợp **Active Flash Liveness** trước khi gửi khung hình kèm `nonce` dùng một lần lên Backend AI. |
| **Mã hóa Media (`HUSHv2`)** | Ảnh/video tải lên mới được mã hóa bằng **AES-GCM** kèm IV ngẫu nhiên; khi tải về, client tính lại **SHA-256** của blob để xác minh toàn vẹn trước khi giải mã. |
| **Tương thích dữ liệu cũ** | Tự động nhận diện tiêu đề phiên bản tệp để tiếp tục giải mã các bản lưu **AES-CBC** cũ mà không làm gián đoạn trải nghiệm người dùng. |
| **Quản lý Phiên & Khóa** | Khóa giải mã chính (`master_key`) và API `session_token` chỉ tồn tại trong bộ nhớ RAM của phiên làm việc, không lưu vĩnh viễn xuống `localStorage`. |
| **Chống chiếm quyền thiết bị** | Kênh Supabase Realtime giám sát liên tục `active_device_id`; ngay khi có thiết bị mới xác thực thành công, phiên cũ lập tức bị hủy và đăng xuất. |

---

## 🛠️ Lưu ý vận hành & Xử lý sự cố

- **Tải lại trang (`F5`) yêu cầu mở khóa lại két:** Vì khóa giải mã và phiên API ký số được giữ hoàn toàn trên RAM để chống đánh cắp qua bộ nhớ lưu trữ trình duyệt, việc tải lại trang sẽ đưa két về trạng thái khóa an toàn.
- **Không gửi được yêu cầu quét mặt hoặc tải ảnh:** Kiểm tra biến `NEXT_PUBLIC_API_URL` trong `.env.local`, quyền truy cập Camera của trình duyệt và đảm bảo tiến trình `uvicorn` của Backend đã khởi chạy thành công trên cổng `8000`.
