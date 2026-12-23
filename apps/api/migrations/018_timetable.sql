-- TimeTable (PRD §6.2, CI-M2). A version of an intake's weekly timetable has
-- many meetings; a meeting is one block (1 hour, or 2 hours together for a
-- laboratory) of a teaching group, with a teacher, a room, a day and periods.
--
-- A draft may hold conflicts: the studio must show them and repair them.
-- Once a version is submitted or published its meetings are frozen, and from
-- then on the database itself refuses a teacher, a room or a group in two
-- places at once.

-- The whole section, or a part of it such as lab group B1. A whole section
-- shares students with its own lab groups; two lab groups do not.
ALTER TABLE teaching_group ADD COLUMN whole_section boolean NOT NULL DEFAULT true;

CREATE TABLE timetable_version (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  intake_id uuid NOT NULL REFERENCES intake(id),
  number integer NOT NULL,
  based_on_id uuid REFERENCES timetable_version(id),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'published', 'superseded', 'rejected')),
  label text,
  -- Last check: hard conflicts and the soft-rule penalty (§6.2 G).
  hard_conflicts integer,
  unplaced_h integer,
  penalty integer,
  -- {hard: [...], unplaced: [...], penalty: {...}} from the separate checker.
  checked jsonb NOT NULL DEFAULT '{}',
  -- Generation progress, so the studio can show "Placing meetings: 41 of 64".
  generation jsonb,
  submitted_by uuid REFERENCES app_user(id),
  submitted_at timestamptz,
  decided_by uuid REFERENCES app_user(id),
  decided_at timestamptz,
  decision_note text,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  UNIQUE (intake_id, number),
  CHECK (decided_by IS NULL OR decided_by <> submitted_by)
);
CALL make_tenant_table('timetable_version');
-- One published version per intake at a time (AC4: people keep seeing it until the next is approved).
CREATE UNIQUE INDEX timetable_one_published ON timetable_version (intake_id) WHERE status = 'published';

CREATE TABLE meeting (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization(id) DEFAULT current_org(),
  version_id uuid NOT NULL REFERENCES timetable_version(id),
  teaching_group_id uuid NOT NULL REFERENCES teaching_group(id),
  -- Copied from the group for the checks and the grid.
  section_id uuid NOT NULL REFERENCES section(id),
  course_id uuid NOT NULL REFERENCES course(id),
  teacher_id uuid REFERENCES teacher(id),
  room_id uuid REFERENCES room(id),
  day smallint NOT NULL CHECK (day BETWEEN 1 AND 7),
  -- Periods of the day, 1-based: [first, first + length).
  first_period smallint NOT NULL CHECK (first_period BETWEEN 1 AND 12),
  length smallint NOT NULL CHECK (length BETWEEN 1 AND 4),
  locked boolean NOT NULL DEFAULT false,
  frozen boolean NOT NULL DEFAULT false,
  -- The version's edit number when this meeting last changed: a 409 marks the cells another coordinator changed.
  rev integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  updated_by uuid REFERENCES app_user(id) DEFAULT current_actor(),
  periods int4range GENERATED ALWAYS AS (int4range(first_period, first_period + length)) STORED,
  -- No double booking in a submitted or published version (§6.2 L).
  CONSTRAINT meeting_teacher_once EXCLUDE USING gist (version_id WITH =, day WITH =, teacher_id WITH =, periods WITH &&) WHERE (frozen AND teacher_id IS NOT NULL),
  CONSTRAINT meeting_room_once EXCLUDE USING gist (version_id WITH =, day WITH =, room_id WITH =, periods WITH &&) WHERE (frozen AND room_id IS NOT NULL),
  CONSTRAINT meeting_group_once EXCLUDE USING gist (version_id WITH =, day WITH =, teaching_group_id WITH =, periods WITH &&) WHERE (frozen)
);
CALL make_tenant_table('meeting');
CREATE INDEX meeting_version ON meeting (version_id);

-- Draft meetings are working data and may be removed; a submitted or
-- published meeting never changes again.
GRANT DELETE ON meeting TO campus_app;
CREATE FUNCTION meeting_frozen_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.frozen THEN
    RAISE EXCEPTION 'meeting % belongs to a submitted or published timetable', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER meeting_frozen BEFORE UPDATE OR DELETE ON meeting FOR EACH ROW EXECUTE FUNCTION meeting_frozen_guard();

-- A student's own sign-in, for their timetable (set when a portal account is made).
ALTER TABLE student ADD COLUMN user_id uuid REFERENCES app_user(id);
