-- Teachers, their limits and what they may teach (PRD §6.7).
-- Absence reasons are categories only: medical details do not belong here.
CREATE TABLE teacher (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  user_id uuid REFERENCES app_user(id),
  full_name text NOT NULL CHECK (length(full_name) BETWEEN 2 AND 120),
  department text NOT NULL,
  weekly_limit_h integer NOT NULL CHECK (weekly_limit_h BETWEEN 1 AND 40),
  other_duties_h integer NOT NULL DEFAULT 0 CHECK (other_duties_h BETWEEN 0 AND 20),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'on_leave', 'left')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (organization_id, user_id)
);
CALL make_tenant_table('teacher');

CREATE TABLE teacher_qualification (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  teacher_id uuid NOT NULL REFERENCES teacher(id),
  course_id uuid NOT NULL REFERENCES course(id),
  -- Approved by the head of department (PRD §6.7 E).
  approved_by uuid REFERENCES app_user(id),
  approved_at timestamptz,
  status text NOT NULL DEFAULT 'approved' CHECK (status IN ('approved', 'withdrawn')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (teacher_id, course_id)
);
CALL make_tenant_table('teacher_qualification');

CREATE TABLE teacher_unavailability (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  teacher_id uuid NOT NULL REFERENCES teacher(id),
  day smallint NOT NULL CHECK (day BETWEEN 1 AND 7),            -- 1 = Monday
  from_time time NOT NULL,
  to_time time NOT NULL,
  reason_category text NOT NULL CHECK (reason_category IN ('other_duty', 'personal', 'study', 'leave')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  CHECK (from_time < to_time)
);
CALL make_tenant_table('teacher_unavailability');
