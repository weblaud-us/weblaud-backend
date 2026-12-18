import { ArgumentsHost, BadRequestException, Logger } from '@nestjs/common';
import { HttpExceptionFilter } from './common/exceptions/http-exception.filter';

describe('optional error monitoring', () => {
  const env = process.env;
  const loadSdk = jest.fn();
  const captureException = jest.fn();
  const init = jest.fn();

  beforeEach(() => {
    process.env = {
      ...env,
      ENV_FILE: '.env.missing-test-file',
      SENTRY_DSN: '',
    };
    jest.doMock('@sentry/nestjs', () => {
      loadSdk();
      return { init, captureException };
    });
  });

  afterEach(() => {
    process.env = env;
    jest.dontMock('@sentry/nestjs');
    jest.clearAllMocks();
    jest.restoreAllMocks();
  });

  it('leaves the SDK unloaded when there is no DSN', () => {
    jest.isolateModules(() => {
      const { reportException } =
        jest.requireActual<typeof import('./instrument')>('./instrument');
      expect(reportException).toBeUndefined();
      expect(loadSdk).not.toHaveBeenCalled();
    });
  });

  it('initializes synchronously and reports only server faults when configured', () => {
    process.env.SENTRY_DSN = 'https://example@errors.example.test/1';
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.isolateModules(() => {
      const { reportException } =
        jest.requireActual<typeof import('./instrument')>('./instrument');
      expect(init).toHaveBeenCalledTimes(1);
      const filter = new HttpExceptionFilter(true, reportException);
      const host = {
        switchToHttp: () => ({
          getRequest: () => ({ method: 'GET', url: '/test' }),
          getResponse: () => ({ status: () => ({ json: jest.fn() }) }),
        }),
      } as unknown as ArgumentsHost;
      filter.catch(new BadRequestException('invalid'), host);
      const failure = new Error('unexpected');
      filter.catch(failure, host);
      expect(captureException).toHaveBeenCalledTimes(1);
      expect(captureException).toHaveBeenCalledWith(failure);
    });
  });
});
