# MOD-06 — Chấm công cho bếp trung tâm

- User yêu cầu tài khoản bếp có chấm công và làm tại chi nhánh Bếp trung tâm.
- Kiểm tra mã nguồn: kitchen trước đây bị ẩn mục chấm công và không gắn `branch_id`; RPC đăng ký ca yêu cầu nhánh của tài khoản khớp nhánh ca.
- Triển khai: tạo `central-kitchen`, gán tài khoản bếp hiện có, tự gán khi tạo hoặc đổi vai trò, mở menu và trang chấm công, giữ quyền nhận đơn từ mọi chi nhánh.
- Đạt: `node scripts/test-kitchen-attendance-branch.mjs`; `node scripts/test-lan-attendance-api-integration.mjs` (đăng nhập bếp, từ chối ca khác nhánh, đăng ký ca bếp, check-in/out); `node scripts/test-kitchen-payslips.mjs`; `node scripts/test-schedule-attendance-registration-sync.mjs`; `node scripts/test-payslip-delivery-notifications.mjs`; `node scripts/test-supabase-egress-refresh.mjs`; `node scripts/test-supmt-readonly-permissions.mjs`; `npx.cmd tsc -b`; `npx.cmd vite build --configLoader runner`; `node scripts/test-production-supabase-bundle.mjs`.
- Chưa xác minh: migration trên Supabase thật, đăng nhập bếp và selfie/GPS trên thiết bị thật. Không thay đổi dữ liệu cloud trong phiên này.
