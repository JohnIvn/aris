import { Module } from '@nestjs/common';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { JwtModule } from '@nestjs/jwt';
import { JwtStrategy } from '../lib/strategy/jwt.strategy';
import { OAuthService } from './oauth.service';
import { BrevoModule } from '../brevo/brevo.module';
import { PasswordResetService } from './password-reset.service';

@Module({
  imports: [
    BrevoModule,
    JwtModule.register({
      global: true,
      secret: process.env.JWT_SECRET,
      signOptions: {
        expiresIn: '7d',
      },
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, JwtStrategy, OAuthService, PasswordResetService],
  exports: [OAuthService],
})
export class AuthModule {}
