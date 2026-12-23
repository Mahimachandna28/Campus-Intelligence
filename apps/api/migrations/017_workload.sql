-- Faculty workload (PRD §6.7, CI-M7). A teaching group is the part of a
-- section that meets for a course together: usually the whole section, or a
-- laboratory group such as B1 when the room is too small. Each group has at
-- most one main teacher. Load = teaching hours + other duties; going above
-- the weekly limit needs an approved exception with an end date.

CREATE TABLE teaching_group (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  section_id uuid NOT NULL REFERENCES section(id),
  course_id uuid NOT NULL REFERENCES course(id),
  code text NOT NULL CHECK (code ~ '^[A-Z0-9-]{1,20}$'),
  students integer NOT NULL CHECK (students BETWEEN 1 AND 500),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (section_id, course_id, code)
);
CALL make_tenant_table('teaching_group');

CREATE TABLE teaching_assignment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  teaching_group_id uuid NOT NULL REFERENCES teaching_group(id),
  teacher_id uuid NOT NULL REFERENCES teacher(id),
  -- Copied from the course when assigned, so history keeps its numbers.
  hours integer NOT NULL CHECK (hours BETWEEN 1 AND 20),
  -- The exception that allowed it above the limit, if any.
  load_exception_id uuid,
  note text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended')),
  ended_at timestamptz,
  ended_reason text,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  CHECK ((status = 'ended') = (ended_at IS NOT NULL))
);
CALL make_tenant_table('teaching_assignment');
-- One main teacher per group (PRD §6.7 L: UNIQUE (term, course, group)).
CREATE UNIQUE INDEX teaching_assignment_one_main ON teaching_assignment (teaching_group_id) WHERE status = 'active';
CREATE INDEX teaching_assignment_teacher ON teaching_assignment (teacher_id) WHERE status = 'active';

-- Hours above the weekly limit, for a while, for a reason (§6.7 F4).
-- The head asks; the registrar decides; nobody decides their own.
CREATE TABLE load_exception (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  teacher_id uuid NOT NULL REFERENCES teacher(id),
  extra_hours integer NOT NULL CHECK (extra_hours BETWEEN 1 AND 10),
  reason text NOT NULL CHECK (length(reason) BETWEEN 5 AND 500),
  ends_on date NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  decided_by uuid REFERENCES app_user(id),
  decided_at timestamptz,
  decision_note text,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  CHECK (decided_by IS NULL OR decided_by <> created_by),
  CHECK ((status = 'pending') = (decided_at IS NULL))
);
CALL make_tenant_table('load_exception');
ALTER TABLE teaching_assignment ADD FOREIGN KEY (load_exception_id) REFERENCES load_exception(id);

-- A teacher says their data is wrong (§6.7 F5). The head answers.
CREATE TABLE workload_report (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  teacher_id uuid NOT NULL REFERENCES teacher(id),
  message text NOT NULL CHECK (length(message) BETWEEN 5 AND 1000),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  answer text,
  resolved_by uuid REFERENCES app_user(id),
  resolved_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor()
);
CALL make_tenant_table('workload_report');

-- The allocation a head approved for an intake, handed to the timetable (§6.7 F6).
CREATE TABLE workload_allocation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  intake_id uuid NOT NULL REFERENCES intake(id),
  department text NOT NULL,
  seq integer NOT NULL,
  assignments jsonb NOT NULL,
  open_groups integer NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (organization_id, intake_id, department, seq)
);
CALL make_tenant_table('workload_allocation');
