-- Invoice discounts requested 2026-12-22. Old receipts and the original RPC stay compatible.
-- Deploy this migration before the frontend; the new RPC never falls back to a full-price sale.
begin;

alter table public.sales_receipts
  add column if not exists subtotal_amount numeric(14,2),
  add column if not exists discount_type text,
  add column if not exists discount_value numeric(14,2) not null default 0,
  add column if not exists discount_amount numeric(14,2) not null default 0;

-- NULL subtotal is intentional for receipts created through older clients/RPCs.
-- Readers use total_amount as the subtotal when no discount was recorded.
alter table public.sales_receipts drop constraint if exists sales_receipts_discount_check;
alter table public.sales_receipts add constraint sales_receipts_discount_check check (
  discount_value >= 0 and discount_amount >= 0
  and discount_amount <= coalesce(subtotal_amount, total_amount)
  and total_amount = coalesce(subtotal_amount, total_amount) - discount_amount
  and (
    (discount_type is null and discount_value = 0 and discount_amount = 0)
    or (discount_type is not null and subtotal_amount is not null and discount_value > 0 and (
      (discount_type = 'percent' and discount_value <= 100
        and discount_amount = least(subtotal_amount, round(subtotal_amount * discount_value / 100)))
      or (discount_type = 'amount' and discount_value = trunc(discount_value) and discount_amount = discount_value)
    ))
  )
);

create or replace function public.create_discounted_pos_receipt(
  p_receipt jsonb,
  p_lines jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  actor public.profiles%rowtype;
  v_id uuid := coalesce(nullif(p_receipt->>'id', '')::uuid, gen_random_uuid());
  v_existing public.sales_receipts%rowtype;
  v_branch text := p_receipt->>'branch_id';
  v_today date := (now() at time zone 'Asia/Bangkok')::date;
  v_date date := coalesce(nullif(p_receipt->>'business_date', '')::date, v_today);
  v_total numeric(14,2);
  v_subtotal numeric(14,2);
  v_discount_type text := nullif(p_receipt->>'discount_type', '');
  v_discount_value numeric := coalesce(nullif(p_receipt->>'discount_value', '')::numeric, 0);
  v_discount_amount numeric(14,2);
  v_quantity numeric(14,3);
  v_sequence integer;
  v_code text;
  v_seller_id uuid;
  v_seller_name text;
  v_stock_rows integer := 0;
  v_missing text;
begin
  select * into actor
  from public.profiles
  where id = auth.uid() and coalesce(active, true);

  if actor.id is null then raise exception 'Tài khoản chưa sẵn sàng để bán hàng.'; end if;
  if actor.role not in ('cashier', 'staff', 'shift_leader', 'manager', 'admin') then
    raise exception 'Tài khoản không có quyền tạo hóa đơn POS.';
  end if;
  if v_branch is null or not exists (select 1 from public.branches where id = v_branch and active) then
    raise exception 'Chi nhánh POS không hợp lệ hoặc đã ngừng hoạt động.';
  end if;
  if actor.role in ('cashier', 'staff') and actor.branch_id is distinct from v_branch then
    raise exception 'Thu ngân chỉ được bán tại chi nhánh được phân công.';
  end if;
  if actor.role in ('shift_leader', 'manager', 'admin')
    and actor.branch_id is distinct from v_branch
    and not public.can_manage_branch(v_branch) then
    raise exception 'Bạn không có quyền bán tại chi nhánh này.';
  end if;
  if v_date is distinct from v_today then raise exception 'POS chỉ được tạo hóa đơn cho ngày hiện tại.'; end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then
    raise exception 'Hóa đơn chưa có sản phẩm.';
  end if;
  if jsonb_array_length(p_lines) = 0 then
    raise exception 'Hóa đơn chưa có sản phẩm.';
  end if;

  -- Idempotency: cùng id đã lưu rồi thì trả lại kết quả cũ, không tạo đơn mới,
  -- không trừ kho lần hai (post_pos_receipt_stock cũng tự chống ghi đôi).
  perform pg_advisory_xact_lock(hashtextextended(v_id::text, 0));
  select * into v_existing from public.sales_receipts where id = v_id;
  if found then
    if v_existing.branch_id is distinct from v_branch or v_existing.created_by is distinct from actor.id then
      raise exception 'Mã hóa đơn đã được sử dụng.';
    end if;
    return jsonb_build_object(
      'id', v_existing.id, 'code', v_existing.code,
      'created_at', v_existing.created_at, 'stock_rows', 0,
      'idempotent', true,
      'subtotal_amount', coalesce(v_existing.subtotal_amount, v_existing.total_amount),
      'discount_type', v_existing.discount_type, 'discount_value', v_existing.discount_value,
      'discount_amount', v_existing.discount_amount,
      'total_amount', v_existing.total_amount, 'total_quantity', v_existing.total_quantity,
      'sales_receipt_items', (select coalesce(jsonb_agg(to_jsonb(i) order by i.created_at, i.id), '[]'::jsonb)
        from public.sales_receipt_items i where i.receipt_id = v_id)
    );
  end if;

  if exists (
    select 1 from jsonb_array_elements(p_lines) line
    where coalesce(nullif(line->>'product_id', ''), '') = ''
       or coalesce((line->>'quantity')::numeric, 0) <= 0
       or (line->>'quantity')::numeric::text in ('NaN', 'Infinity', '-Infinity')
  ) then raise exception 'Chi tiết hóa đơn thiếu sản phẩm hoặc số lượng không hợp lệ.'; end if;

  -- Món phải có trong danh mục và có giá bán > 0 — GIÁ SERVER là giá duy nhất.
  select string_agg(distinct line->>'product_id', ', ')
  into v_missing
  from jsonb_array_elements(p_lines) line
  left join public.products product
    on product.id = line->>'product_id'
   and coalesce(product.active, true)
   and product.deleted_at is null
  where product.id is null or coalesce(product.price, 0) <= 0;
  if v_missing is not null then
    raise exception 'Món chưa có giá bán trong danh mục (%). Admin cần đặt giá ở Trung tâm điều khiển trước khi bán.', v_missing;
  end if;

  -- Tổng số lượng + doanh thu tính từ GIÁ TRONG DATABASE, bỏ qua giá client gửi.
  select coalesce(sum((line->>'quantity')::numeric), 0),
         coalesce(sum(round((line->>'quantity')::numeric * product.price, 2)), 0)
  into v_quantity, v_total
  from jsonb_array_elements(p_lines) line
  join public.products product on product.id = line->>'product_id';

  if v_quantity <= 0 or v_total <= 0 then raise exception 'Số lượng hoặc tổng tiền hóa đơn không hợp lệ.'; end if;

  v_subtotal := v_total;
  if v_discount_value::text in ('NaN', 'Infinity', '-Infinity') or v_discount_value < 0 then
    raise exception 'Mức giảm phải là số không âm.';
  end if;
  if v_discount_type is not null and v_discount_type not in ('percent', 'amount') then
    raise exception 'Kiểu giảm hóa đơn không hợp lệ.';
  end if;
  if v_discount_type is null and v_discount_value <> 0 then
    raise exception 'Vui lòng chọn kiểu giảm hóa đơn.';
  end if;
  if v_discount_type = 'percent' and (v_discount_value > 100 or v_discount_value <> round(v_discount_value, 2)) then
    raise exception 'Nhập từ 0 đến 100%%, tối đa 2 chữ số thập phân.';
  end if;
  if v_discount_type = 'amount' and (v_discount_value > v_subtotal or v_discount_value <> trunc(v_discount_value)) then
    raise exception 'Tiền giảm phải là số nguyên không vượt quá tạm tính.';
  end if;
  v_discount_amount := least(v_subtotal, case when v_discount_type = 'percent'
    then round(v_subtotal * v_discount_value / 100) else v_discount_value end);
  if v_discount_value = 0 then v_discount_type := null; end if;
  v_total := v_subtotal - v_discount_amount;

  if actor.role = 'cashier' then
    v_seller_id := actor.id;
    v_seller_name := actor.full_name;
  else
    v_seller_id := coalesce(nullif(p_receipt->>'seller_id', '')::uuid, actor.id);
    v_seller_name := coalesce(nullif(trim(p_receipt->>'seller_name'), ''), actor.full_name);
  end if;

  perform pg_advisory_xact_lock(hashtext(v_branch || '|' || v_date::text));
  select coalesce(max(nullif(regexp_replace(code, '^.*-', ''), '')::integer), 0) + 1
  into v_sequence
  from public.sales_receipts
  where branch_id = v_branch and business_date = v_date and code ~ '-[0-9]+$';
  v_code := 'HD' || to_char(v_date, 'DDMM') || '-' || lpad(v_sequence::text, 3, '0');

  -- payment_method giữ mặc định 'cash' cho tương thích cột NOT NULL cũ; nghiệp
  -- vụ không còn thu tiền nên customer_paid = null, change_amount = 0.
  insert into public.sales_receipts (
    id, code, branch_id, business_date, seller_id, seller_name, payment_method,
    total_quantity, total_amount, customer_paid, change_amount, created_by,
    subtotal_amount, discount_type, discount_value, discount_amount
  ) values (
    v_id, v_code, v_branch, v_date, v_seller_id, v_seller_name, 'cash',
    v_quantity, v_total, null, 0, actor.id,
    v_subtotal, v_discount_type, v_discount_value, v_discount_amount
  );

  -- unit_price = giá database tại thời điểm bán (snapshot bất biến của hóa đơn).
  insert into public.sales_receipt_items (
    receipt_id, allocation_id, product_id, product_name, quantity, unit_price, line_total
  )
  select v_id,
         nullif(line->>'allocation_id', '')::uuid,
         line->>'product_id',
         coalesce(nullif(trim(line->>'product_name'), ''), product.name),
         (line->>'quantity')::numeric,
         product.price,
         round((line->>'quantity')::numeric * product.price, 2)
  from jsonb_array_elements(p_lines) line
  join public.products product on product.id = line->>'product_id';

  -- Trừ kho ngay trong transaction bán hàng: hóa đơn và phiếu xuất luôn đi cùng nhau.
  v_stock_rows := public.post_pos_receipt_stock(v_id);

  return jsonb_build_object(
    'id', v_id, 'code', v_code, 'created_at', now(),
    'total_amount', v_total, 'total_quantity', v_quantity,
    'stock_rows', v_stock_rows,
    'subtotal_amount', v_subtotal, 'discount_type', v_discount_type,
    'discount_value', v_discount_value, 'discount_amount', v_discount_amount,
    'sales_receipt_items', (select coalesce(jsonb_agg(to_jsonb(i) order by i.created_at, i.id), '[]'::jsonb)
      from public.sales_receipt_items i where i.receipt_id = v_id)
  );
end;
$$;

revoke all on function public.create_discounted_pos_receipt(jsonb, jsonb) from public;
grant execute on function public.create_discounted_pos_receipt(jsonb, jsonb) to authenticated;

notify pgrst, 'reload schema';

commit;
