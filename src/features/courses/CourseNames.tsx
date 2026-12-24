/** A few courses by name, for a round that could be at any of them. */
import { useEffect, useState } from 'react';
import { orList } from '@/lib/roundWhen';
import { loadCourseName, shortCourse } from './useCourseName';

export function useCourseNames(ids: string[] | null | undefined): string[] {
  const [names, setNames] = useState<string[]>([]);
  const key = (ids ?? []).join(',');
  useEffect(() => {
    let live = true;
    Promise.all(key ? key.split(',').map(loadCourseName) : []).then((all) => live && setNames(all.filter((n): n is string => !!n).map(shortCourse)));
    return () => {
      live = false;
    };
  }, [key]);
  return names;
}

export const coursesText = (names: string[]) => (names.length ? orList(names) : 'Any course');
