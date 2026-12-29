import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const source = async (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8')
const [migration, app, shell, launcher, attendancePage, attendanceLib, access, edge, kitchen, lan, adminPage] = await Promise.all([
  source('supabase/migrations/20261210000100_central_kitchen_attendance.sql'),
  source('src/App.tsx'),
  source('src/components/AppShell.tsx'),
  source('src/pages/LauncherPage.tsx'),
  source('src/pages/AttendancePage.tsx'),
  source('src/lib/attendance.ts'),
  source('src/lib/access.ts'),
  source('supabase/functions/manage-employee/index.ts'),
  source('src/pages/KitchenPage.tsx'),
  source('scripts/lan-server.mjs'),
  source('src/pages/AdminPage.tsx'),
])

assert.match(migration, /insert into public\.branches[\s\S]*'central-kitchen', 'Bếp trung tâm', true/)
assert.match(migration, /update public\.profiles[\s\S]*where role = 'kitchen'/)
assert.match(migration, /when p_role = 'kitchen' then 'central-kitchen'/)
assert.match(app, /if \(page === 'attendance'\) return \(user\.role !== 'manager' && user\.role !== 'cashier'\)/)
assert.match(shell, /id: 'attendance',[\s\S]*?label: 'Chấm công',[\s\S]*?canShow: \(user\) => user\.role !== 'cashier'/)
assert.doesNotMatch(launcher, /user\.role === 'kitchen' \|\| user\.role === 'manager'/)
assert.match(attendancePage, /if \(user\.role === 'kitchen'\) return \[user\.branchId \|\| 'central-kitchen'\]/)
assert.match(access, /isBranchlessRole\(role: Role\) \{\s*return role === 'manager' \|\| role === 'supmt'/)
assert.match(edge, /const branchId = branchlessRole \? null : String\(payload\.branchId \|\| ''\)/)
assert.match(attendanceLib, /if \(user\.role === 'kitchen'\) return branchIds\(\)/)
assert.match(kitchen, /fetchSupplyRequests\(user, 'all'/)
assert.match(lan, /function canAccessAttendanceBranch\(user, branchId\)[\s\S]*branchId === user\.branchId/)
assert.match(adminPage, /branchId: isBranchlessRole\(employee\.role\) \? undefined : draft\.branchId/)
assert.doesNotMatch(adminPage, /employee\.role === 'kitchen' \? \([\s\S]*?Bếp trung tâm/)

console.log('KITCHEN_ATTENDANCE_BRANCH_OK')
