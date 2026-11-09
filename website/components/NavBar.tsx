export default function NavBar() {
  return (
    <header class="site-header">
      <nav class="site-nav" aria-label="Main navigation">
        <a class="site-brand" href="/">
          <img src="/logo.svg" width="22" height="22" alt="" />
          <span>andromeda</span>
        </a>
        <div class="site-links">
          <a href="/docs/index">Docs</a>
          <a href="/std">Std</a>
          <a href="/satellites">Satellites</a>
          <a href="/blog">Blog</a>
          <a href="/search" aria-label="Search documentation">Search</a>
          <a href="https://github.com/tryandromeda/andromeda">GitHub ↗</a>
        </div>
      </nav>
    </header>
  );
}
