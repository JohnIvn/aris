export function formatProgramSection(
  programValue: unknown,
  yearValue: unknown,
  sectionValue: unknown,
): string {
  const section = String(sectionValue ?? '').trim();
  if (/^[A-Za-z][A-Za-z-]*\s+\d/.test(section)) return section;

  const program = String(programValue ?? '').trim();
  const year = Number(yearValue);
  if (!program || !Number.isInteger(year) || year < 1) {
    return section || '—';
  }

  return section ? `${program} ${year}-${section}` : `${program} ${year}`;
}

export function formatCourseTitle(
  courseValue: unknown,
  codeValue: unknown,
): string {
  const course = String(courseValue ?? '').trim();
  const code = String(codeValue ?? '').trim();
  if (!code) return course || 'COURSE';
  if (!course) return code;
  return course.toLowerCase().includes(code.toLowerCase())
    ? course
    : `${code} — ${course}`;
}
