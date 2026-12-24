import { Link } from 'react-router-dom';

export function NotFound() {
  return (
    <div className="mx-auto max-w-sheet px-4 py-12 text-center">
      <h1 className="text-2xl">That page doesn't exist</h1>
      <p className="mt-2 text-ink-soft">The link may be old or mistyped.</p>
      <Link to="/" className="btn-primary mt-5">
        Go to the board
      </Link>
    </div>
  );
}
