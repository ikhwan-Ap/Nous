export default function NotFound() {
  return (
    <div role="main" className="flex flex-col items-center justify-center h-full gap-4">
      <h1 id="not-found-heading" aria-labelledby="not-found-heading" className="text-2xl font-bold">
        Page Not Found
      </h1>
      <p className="text-muted-foreground">The page you are looking for does not exist.</p>
      <a href="/" className="underline text-primary hover:text-primary/80">
        Back to Project
      </a>
    </div>
  );
}
