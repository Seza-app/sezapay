"use strict";
const table = "giftCardTransactions";

module.exports = {
  up: (queryInterface, Sequelize) => {
    return queryInterface.createTable(table, {
      id: {
        allowNull: false,
        autoIncrement: true,
        primaryKey: true,
        type: Sequelize.INTEGER,
      },
      transactionId: {
        allowNull: true,
        type: Sequelize.STRING,
      },
      productId: {
        allowNull: false,
        type: Sequelize.STRING,
      },
      countryCode: {
        allowNull: false,
        type: Sequelize.STRING(2),
      },
      quantity: {
        allowNull: false,
        type: Sequelize.INTEGER,
        defaultValue:1
      },
      unitPrice: {
        allowNull: false,
        type: Sequelize.DECIMAL(10, 2),
      },
      totalPrice: {
        allowNull: false,
        type: Sequelize.DECIMAL(10, 2),
      },
      senderName: {
        allowNull: true,
        type: Sequelize.STRING,
      },
      receiverEmail: {
        allowNull: true,
        type: Sequelize.STRING,
      },
      receiverCountryIso: {
        allowNull: true,
        type: Sequelize.STRING(2),
      },
      receiverPhone: {
        allowNull: true,
        type: Sequelize.STRING,
      },
      receiverName: {
        allowNull: true,
        type: Sequelize.STRING,
      },
      stripeIntentId: {
        allowNull: false,
        type: Sequelize.STRING,
      },
      brandId: {
        allowNull: true,
        type: Sequelize.STRING,
      },
      brandName: {
        allowNull: true,
        type: Sequelize.STRING,
      },
      logoUrl: {
        allowNull: true,
        type: Sequelize.STRING,
      },
      categoryId: {
        allowNull: true,
        type: Sequelize.STRING,
      },
        categoryName : {
          allowNull: true,
          type: Sequelize.STRING,
          },
      fkUserId: {
        allowNull: false,
        type: Sequelize.INTEGER,
      },
      status: {
        allowNull: false,
        type: Sequelize.ENUM("pending", "completed", "declined"),
        defaultValue: "completed",
      },
      discountAmount: {
        allowNull: false,
        type: Sequelize.DECIMAL(10, 2),
        defaultValue: 0,
      },
      refundDate: {
        allowNull: true,
        type: Sequelize.INTEGER,
      },
      errorMessage: {
        allowNull: true,
        type: Sequelize.STRING,
      },
      errorCode: {
        allowNull: true,
        type: Sequelize.STRING,
      },
      senderCurrency: {
        allowNull: true,
        type: Sequelize.STRING(3),
      },
      archive: {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },
      createdAt: {
        allowNull: false,
        type: Sequelize.INTEGER,
      },
      updatedAt: {
        allowNull: false,
        type: Sequelize.INTEGER,
      },
    });
  },
  down: (queryInterface) => {
    return queryInterface.dropTable(table);
  },
};
