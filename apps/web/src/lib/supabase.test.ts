import { describe, expect, it } from 'vitest';
import { resolveSupabaseConfig } from './supabase.ts';

describe('resolveSupabaseConfig', () => {
  const env = { VITE_SUPABASE_URL: 'http://127.0.0.1:54321', VITE_SUPABASE_ANON_KEY: 'build-key' };

  it('prefers the run-time config written by the container', () => {
    expect(resolveSupabaseConfig({ supabaseUrl: 'http://staging.lab/', supabaseAnonKey: 'rt-key' }, env))
      .toEqual({ url: 'http://staging.lab', anonKey: 'rt-key' });
  });

  it('falls back to the build-time env when /config.js is empty or missing', () => {
    expect(resolveSupabaseConfig({}, env)).toEqual({ url: 'http://127.0.0.1:54321', anonKey: 'build-key' });
    expect(resolveSupabaseConfig(undefined, env)).toEqual({ url: 'http://127.0.0.1:54321', anonKey: 'build-key' });
    expect(resolveSupabaseConfig({ supabaseUrl: '  ', supabaseAnonKey: '' }, env)).toEqual({ url: 'http://127.0.0.1:54321', anonKey: 'build-key' });
  });

  it('is demo mode (both undefined) when nothing is configured', () => {
    expect(resolveSupabaseConfig(undefined, {})).toEqual({ url: undefined, anonKey: undefined });
  });
});
