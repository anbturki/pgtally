export interface TextFormat {
  readonly pattern: RegExp;
  readonly maxLength: number;
  readonly hint: string;
}

/** Neither can hold a comma, a quote or a line break, or start as a spreadsheet formula does, so an export can print them as they are. */
export const CUSTOMER_FORMAT: TextFormat = {
  pattern: /^[A-Za-z0-9][A-Za-z0-9._:@|/+=-]*$/,
  maxLength: 200,
  hint: "start with a letter or digit, then use letters, digits and . _ : @ | / + = -",
};

export const METER_NAME_FORMAT: TextFormat = {
  pattern: /^[a-z0-9][a-z0-9._-]*$/,
  maxLength: 100,
  hint: "start with a small letter or digit, then use small letters, digits and . _ -",
};
