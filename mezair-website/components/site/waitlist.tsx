export function Waitlist() {
  // This route starts an AuthKit redirect. Only request it on explicit navigation.
  return (
    <a className="waitlist" href="/waitlist">
      Join the waitlist
    </a>
  );
}
