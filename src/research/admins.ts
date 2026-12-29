/** Whether `email` is in a comma-separated list of admin emails. Case and spaces do not matter. */
export function isListed(email: string, list: string): boolean {
  const wanted = email.trim().toLowerCase();
  return (
    wanted !== "" &&
    list
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .includes(wanted)
  );
}
