import { usePersonNames } from '../ui/person-names';

/** Someone's name, with the sign-in it was recorded under on hover. */
export function PersonName({ id, className }: { id: string; className?: string }) {
  const name = usePersonNames()(id);
  return (
    <span className={className} title={name === id ? undefined : id}>
      {name}
    </span>
  );
}
