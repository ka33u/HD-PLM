export const departmentCategories = {
  technical: '设计 / 技术',
  manufacturing: '生产 / 制造',
  procurement: '采购',
  process: '工艺',
  quality: '质量',
} as const
export type DepartmentCategory = keyof typeof departmentCategories
export function isDepartmentCategory(
  role: unknown,
): role is DepartmentCategory {
  return typeof role === 'string' && Object.hasOwn(departmentCategories, role)
}
export type RegistrationDepartment = {
  id: string
  name: string
  role: DepartmentCategory
}
