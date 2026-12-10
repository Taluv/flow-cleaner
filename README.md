# FlowClean

Ứng dụng web **100% client-side (offline trên trình duyệt)** giúp xóa watermark ngôi sao 4 cánh (Google Flow / Gemini) và xóa sạch toàn bộ metadata (EXIF, XMP, C2PA, IPTC, PNG text chunks...) mà **không gửi ảnh lên bất kỳ server nào**.

## Tính năng chính

- **Tự động nhận diện watermark**: Dò chính xác tâm, bán kính, độ cong cánh sao và độ mờ (alpha) trên nhiều độ phân giải (1K, 2K, 4K).
- **Xóa logo giữ nguyên chi tiết nền**: Dùng Reverse Alpha Blending kết hợp làm mịn viền giữ nét (edge-preserving perimeter healing).
- **Xem trước trực quan**:
  - Thanh trượt **Split (Gốc / Đã xóa)**
  - **Kính lúp 4×** vùng góc logo, hỗ trợ kéo trực tiếp tâm nếu cần tinh chỉnh thủ công
- **Kiểm tra & Xóa sạch Metadata**: Quét và so sánh metadata Trước / Sau (EXIF, XMP/AI provenance, C2PA/JUMBF, IPTC, PNG `tEXt`/`iTXt`/`eXIf`, WebP chunks...) bằng cách re-encode ảnh sạch trên trình duyệt.
- **Xử lý hàng loạt**: Kéo thả nhiều ảnh hoặc cả thư mục, xuất từng ảnh, tải về file **ZIP**, hoặc lưu trực tiếp vào thư mục (trên Chrome/Edge).

## Chạy trên máy (Local)

```bash
npm install
npm run dev
```

Hoặc trên Windows, chạy trực tiếp file `start.bat`.

Build bản production:

```bash
npm run build
```

## Deploy miễn phí (Vercel / Cloudflare Pages / Netlify / GitHub Pages)

Kết nối repository này với nền tảng bạn chọn và dùng cấu hình mặc định của Vite:

- **Build command**: `npm run build`
- **Output directory**: `dist`
