export type PasswordStrength = {
  /** How many of the three meter segments to fill. */
  level: 0 | 1 | 2 | 3;
  label: string;
};

/** A rough guide for the person choosing a password; the server only requires 8 characters. */
export function passwordStrength(password: string): PasswordStrength {
  if (password.length === 0) {
    return { level: 0, label: "At least 8 characters are required." };
  }
  if (password.length < 8) {
    return { level: 0, label: "Too short: at least 8 characters." };
  }
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((pattern) =>
    pattern.test(password),
  ).length;
  if (password.length >= 16 || (password.length >= 12 && classes >= 3)) {
    return { level: 3, label: "Strong." };
  }
  if (password.length >= 12 || classes >= 3) {
    return { level: 2, label: "Good." };
  }
  return { level: 1, label: "Fine, but a longer one is safer." };
}
