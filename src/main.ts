// Must stay the first import: Sentry has to load before the modules it watches.
import './instrument';
import { ValidationPipe } from '@nestjs/common';
import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { Express } from 'express';
import { requestContextMiddleware } from './common/request-context';
import { SecurityEventService } from './tracking/security-event.service';
import { SecurityExceptionFilter } from './tracking/security-exception.filter';
import { ErrorLogService } from './errors/error-log.service';
import { CapturingLogger } from './errors/capturing-logger';
import {
  CRASH_LOG_PATH,
  installCrashLogging,
  markCleanShutdown,
  writeCrashLog,
} from './common/crash-logger';
import { closePdfRenderer } from './agreement/pdf-renderer';

async function bootstrap() {
  // Fatal events go to a file as well as stdout, and a signal gets Chromium
  // closed before we exit — a browser left behind keeps its memory until the
  // kernel reaps it, which on a small server is how the *next* start fails.
  installCrashLogging({
    onShutdown: async () => {
      await closePdfRenderer();
    },
  });

  try {
    // rawBody: Stripe webhooks are verified against the exact bytes sent.
    // logger: prints as Nest's default does, and also records every
    // logger.error(...) for Admin -> Internal Errors.
    const app = await NestFactory.create(AppModule, {
      rawBody: true,
      logger: new CapturingLogger(),
    });

    const port = Number(process.env.PORT) || 5000;
    const host = process.env.HOST || '127.0.0.1';
    const frontendOrigin = process.env.FRONTEND_URL || 'http://localhost:3000';
    const isProd = process.env.NODE_ENV === 'production';

    const expressApp = app.getHttpAdapter().getInstance() as Express;

    if (process.env.TRUST_PROXY === 'true') {
      expressApp.set('trust proxy', 1);
    }

    expressApp.use(
      helmet({
        contentSecurityPolicy: isProd ? undefined : false,
      }),
    );

    expressApp.use(cookieParser());

    // Who is acting and from where, for the audit records.
    expressApp.use(requestContextMiddleware);

    app.enableCors({
       origin: [frontendOrigin, 'https://app.letsprenup.co.uk'],
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'Accept'],
      // Lets the browser read the file name of a downloaded agreement.
      exposedHeaders: ['Content-Disposition'],
    });

    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: false }),
    );

    // Refused requests are logged as unauthorized access attempts, and 5xx
    // responses are recorded as internal errors.
    app.useGlobalFilters(
      new SecurityExceptionFilter(
        app.get(HttpAdapterHost).httpAdapter,
        app.get(SecurityEventService),
        app.get(ErrorLogService),
      ),
    );

    const globalPrefix = process.env.GLOBAL_PREFIX || 'api';
    app.setGlobalPrefix(globalPrefix);

    // The API documentation page (/api/docs) lists every route. It is for
    // developers, so the live server does not serve it.
    if (!isProd) {
      const swaggerConfig = new DocumentBuilder()
        .setTitle('Prenup API')
        .setDescription('Prenup backend APIs')
        .setVersion('1.0')
        .addBearerAuth(
          {
            type: 'http',
            scheme: 'bearer',
            bearerFormat: 'JWT',
          },
          'bearer-jwt',
        )
        .build();

      const document = SwaggerModule.createDocument(app, swaggerConfig);
      SwaggerModule.setup(`${globalPrefix}/docs`, app, document);
    }

    await app.listen(port, host);
    console.log(`Server running on ${await app.getUrl()}`);
    console.log(`Crash log: ${CRASH_LOG_PATH}`);
  } catch (err) {
    // A failed start is the one crash that never reached the log before: the
    // process exited here and pm2 restarted it, over and over, with only
    // stdout to show why.
    writeCrashLog('bootstrap failure', (err as Error)?.stack ?? String(err));
    console.error('Failed to bootstrap application', err);
    markCleanShutdown('exiting after bootstrap failure');
    process.exit(1);
  }
}

bootstrap();
