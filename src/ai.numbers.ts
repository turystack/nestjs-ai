/** Whether an option left out, or a positive integer: `NaN` from an unset variable is neither. */
export const isPositiveInteger = (value: number | undefined) =>
	value === undefined || (Number.isInteger(value) && value > 0)
