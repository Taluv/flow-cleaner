# FlowClean

Ứng dụng web **100% client-side (offline trên trình duyệt)** giúp xóa watermark ngôi sao 4 cánh (Google Flow / Gemini) và xóa sạch toàn bộ metadata (EXIF, XMP, C2PA, IPTC, PNG text chunks...) mà **không gửi ảnh lên bất kỳ server nào**.

![Giao diện chính FlowClean — So sánh Trước / Sau](./docs/images/studio-split.png)

## So sánh Trước / Sau (Phóng to 3× vùng góc logo)

Ảnh mẫu dưới đây minh họa quá trình tự động nhận diện tâm, bán kính, độ mở cánh sao và khôi phục nền bằng **Reverse Alpha Blending + Làm mịn viền giữ nét**, đồng thời dọn sạch 4 lớp metadata ẩn (`EXIF`, `XMP / AI Provenance`, `C2PA`, `Comment`):

![So sánh Trước / Sau khi xóa logo Flow](./docs/images/before-after-grid.png)

## Kính lúp 4× & Kiểm tra Metadata

Chế độ **Soi góc logo 4×** chia đôi trực tiếp ngay tại tâm watermark để đối chiếu từng pixel Trước / Sau, hỗ trợ kéo khung tâm nếu cần tinh chỉnh thủ công và đối chiếu bảng metadata Trước / Sau khi xuất file:

![Kính lúp 4× và Bảng kiểm tra Metadata](./docs/images/studio-loupe-metadata.png)

## Tính năng chính

- **Tự động nhận diện watermark**: Dò chính xác tâm, bán kính, độ cong cánh sao và độ mờ (alpha) trên nhiều độ phân giải (1K, 2K, 4K).
- **Xóa logo giữ nguyên chi tiết nền**: Dùng Reverse Alpha Blending kết hợp làm mịn viền giữ nét (edge-preserving perimeter healing).
- **Xem trước trực quan**:
  - Thanh trượt **So sánh Trước / Sau (Split)**
  - **Soi góc logo 4×** hỗ trợ kéo trực tiếp khung tâm để tinh chỉnh tọa độ
- **Kiểm tra & Xóa sạch Metadata**: Quét và so sánh metadata Trước / Sau (EXIF, XMP/AI provenance, C2PA/JUMBF, IPTC, PNG `tEXt`/`iTXt`/`eXIf`, WebP chunks...) bằng cách re-encode ảnh sạch trên trình duyệt.
- **Xử lý hàng loạt**: Kéo thả nhiều ảnh hoặc cả thư mục, xuất từng ảnh, tải về file **ZIP**, hoặc lưu trực tiếp vào thư mục (trên Chrome/Edge).

## Cách 1 — Dùng trực tiếp trên Web & Điện thoại (iPhone / Android)

Mở trực tiếp trên trình duyệt (Chrome, Safari...) thông qua **GitHub Pages**, không cần cài đặt:

- Link web: **https://taluv.github.io/flow-cleaner/**
- Xử lý **100% trực tiếp trên máy / điện thoại**, không gửi ảnh lên server.
- Trên **iPhone (Safari)** hoặc **Android (Chrome)**: hỗ trợ bấm **Thêm vào màn hình chính (Add to Home Screen)** để dùng như ứng dụng, kéo thanh so sánh / tâm logo bằng cảm ứng và dùng nút **Lưu vào Ảnh / Chia sẻ** để lưu thẳng vào thư viện ảnh.

## Cách 2 — Chạy ngay bằng 1 file duy nhất (Offline trên máy tính)

Phù hợp nhất để gửi file trực tiếp hoặc mở khi không có mạng trên máy tính:

1. Tải file [`FlowClean.html`](./FlowClean.html) (bấm vào tên file trên GitHub rồi chọn **Download raw file** `↓`, hoặc tải cả ZIP rồi giải nén).
2. **Bấm đúp chuột** vào `FlowClean.html` để mở trực tiếp bằng Chrome / Edge / Firefox — chạy 100% offline, không cần cài Node.js hay chạy `start.bat`.

## Cách 3 — Chạy trên máy bằng Node.js (Local)

```bash
npm install
npm run dev
```

Hoặc trên Windows, giải nén thư mục rồi chạy trực tiếp file `start.bat`.

Build bản production (`dist/`) hoặc đóng gói lại 1 file HTML độc lập (`FlowClean.html`):

```bash
npm run build
npm run build:singlefile
```

## Deploy miễn phí (Vercel / Cloudflare Pages / Netlify / GitHub Pages)

Kết nối repository này với nền tảng bạn chọn và dùng cấu hình mặc định của Vite:

- **Build command**: `npm run build`
- **Output directory**: `dist`
