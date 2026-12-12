function toDisplayString(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value).trim();
  }
  return '';
}

export function formatProgramSection(
  programValue: unknown,
  yearValue: unknown,
  sectionValue: unknown,
): string {
  const section = toDisplayString(sectionValue);
  if (/^[A-Za-z][A-Za-z-]*\s+\d/.test(section)) return section;

  const program = toDisplayString(programValue);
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
  const course = toDisplayString(courseValue);
  const code = toDisplayString(codeValue);
  if (!code) return course || 'COURSE';
  if (!course) return code;
  return course.toLowerCase().includes(code.toLowerCase())
    ? course
    : `${code} — ${course}`;
}
