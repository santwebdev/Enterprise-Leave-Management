export type Employee = {
  id: number; code: string; name: string; email: string; role: 'EMPLOYEE' | 'MANAGER' | 'HR';
  department_id: number | null; manager_id: number | null; active: number; must_change_password: number;
  department_name?: string; manager_name?: string;
};
export type Department = { id: number; name: string };
