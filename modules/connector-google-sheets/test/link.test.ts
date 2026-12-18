import { describe, expect, it } from 'vitest';
import { exportUrl, parseSpreadsheetLink } from '../src/link';
import { googleSheetsConfigSchema, resolveExportUrl, resolveGid } from '../src/connector';
import { SHEET_ID } from './support';

describe('parseSpreadsheetLink', () => {
  it.each([
    [`https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit#gid=123`, '123'],
    [`https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit?usp=sharing`, null],
    [`https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit?gid=77#gid=77`, '77'],
    [`https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv&gid=5`, '5'],
    [`https://docs.google.com/spreadsheets/d/${SHEET_ID}`, null],
    [`https://docs.google.com/spreadsheets/d/${SHEET_ID}/`, null],
    [`https://docs.google.com/spreadsheets/u/1/d/${SHEET_ID}/edit#gid=9`, '9'],
  ])('reads the id and tab from %s', (url, gid) => {
    expect(parseSpreadsheetLink(url)).toEqual({ spreadsheetId: SHEET_ID, gid });
  });

  it('prefers the fragment gid over the query gid', () => {
    const link = parseSpreadsheetLink(
      `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit?gid=1#gid=2`,
    );
    expect(link?.gid).toBe('2');
  });

  it.each([
    'not a url',
    'http://docs.google.com/spreadsheets/d/abc/edit',
    'https://example.com/spreadsheets/d/abc/edit',
    'https://docs.google.com/document/d/abc/edit',
    'https://docs.google.com/spreadsheets/d/e/2PACX-abc/pubhtml',
    'https://docs.google.com/spreadsheets/d//edit',
  ])('rejects %s', (url) => {
    expect(parseSpreadsheetLink(url)).toBeNull();
  });

  it('ignores a non-numeric gid', () => {
    expect(
      parseSpreadsheetLink(`https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit#gid=abc`)?.gid,
    ).toBeNull();
  });
});

describe('export URL', () => {
  it('targets the CSV export endpoint of the tab', () => {
    expect(exportUrl(SHEET_ID, '42')).toBe(
      `https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv&gid=42`,
    );
  });

  it('uses an explicit gid, then the link gid, then 0', () => {
    const url = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit#gid=3`;
    expect(resolveGid({ url, gid: '8' })).toBe('8');
    expect(resolveGid({ url })).toBe('3');
    expect(resolveGid({ url: `https://docs.google.com/spreadsheets/d/${SHEET_ID}` })).toBe('0');
    expect(resolveExportUrl({ url })).toBe(
      `https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv&gid=3`,
    );
  });
});

describe('googleSheetsConfigSchema', () => {
  it('accepts a sheet link and fills the header row default', () => {
    const config = googleSheetsConfigSchema.parse({
      url: `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit#gid=0`,
    });
    expect(config.headerRow).toBe(1);
    expect(config.gid).toBeUndefined();
  });

  it('rejects links that are not Google Sheets, bad gids and a header row below 1', () => {
    expect(googleSheetsConfigSchema.safeParse({ url: 'https://example.com/x.csv' }).success).toBe(
      false,
    );
    expect(
      googleSheetsConfigSchema.safeParse({
        url: `https://docs.google.com/spreadsheets/d/${SHEET_ID}`,
        gid: 'Sheet1',
      }).success,
    ).toBe(false);
    expect(
      googleSheetsConfigSchema.safeParse({
        url: `https://docs.google.com/spreadsheets/d/${SHEET_ID}`,
        headerRow: 0,
      }).success,
    ).toBe(false);
  });
});
